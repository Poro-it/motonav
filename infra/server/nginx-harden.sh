#!/usr/bin/env bash
# On the server, as root, after certbot has added TLS to the nginx sites. Safe to repeat.
#   sudo bash nginx-harden.sh [motonav.app]
# What it adds, and why it is a script of its own: certbot rewrites the site files, so setup.sh
# cannot simply write them again.
#  - an access log without query strings: a sign-out carries the rider's ID token (name, email) in
#    its address, and a place search carries the typed text and a rough position. None of it is logged.
#  - HSTS in the server blocks. (At http level it was lost: a block with add_header lines of its own
#    does not inherit it.)
#  - HTTP/2, no nginx version in answers
#  - www over plain http goes to the bare name in one hop
#  - the upgrade page (upgrade-page.sh) carries the same safety headers as every other answer: its
#    block has add_header lines of its own, so it had lost them
#  - the follow link's data address has a request limit of its own
#  - the sign-in address: its front door leads to the site, and search engines are told to stay out
set -euo pipefail
DOMAIN="${1:-motonav.app}"
cat > /etc/nginx/conf.d/motonav-log.conf <<'CONF'
map $http_referer $ref_noargs { default "-"; "~^(?<r>[^?]+)" $r; }
log_format noargs '$remote_addr - $remote_user [$time_local] "$request_method $uri $server_protocol" $status $body_bytes_sent "$ref_noargs" "$http_user_agent"';
CONF
sed -i '/Strict-Transport-Security/d' /etc/nginx/conf.d/motonav-limits.conf
grep -q 'zone=follow' /etc/nginx/conf.d/motonav-limits.conf || echo 'limit_req_zone $binary_remote_addr zone=follow:10m rate=60r/m;' >> /etc/nginx/conf.d/motonav-limits.conf
# Ubuntu's nginx.conf sets server_tokens itself: turn that one off
sed -i -E 's/^([[:space:]]*)#?[[:space:]]*server_tokens[[:space:]]+[a-z]+;/\1server_tokens off;/' /etc/nginx/nginx.conf
cd /etc/nginx/sites-available
cp -a motonav motonav.bak; cp -a motonav-id motonav-id.bak; cp -a motonav-www motonav-www.bak
DOMAIN="$DOMAIN" python3 - <<'PY'
import os, re
domain = os.environ['DOMAIN']
MARK = ' # mn-harden'
HSTS = '  add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;' + MARK
for name in ('motonav', 'motonav-id', 'motonav-www'):
    text = open(name).read()
    # a marked line whose quoted text runs over several lines (the robots.txt answer) goes as a whole:
    # dropping only its last line left an open quote, and nginx refused the second run
    text = re.sub(r'(?m)^[^\n"]*"[^"\n]*\n[^"]*"; \}' + re.escape(MARK) + r'\n?', '', text)
    lines = [l for l in text.split('\n') if not l.endswith(MARK)]
    text = '\n'.join(lines)
    blocks = re.split(r'(?m)^(?=server \{)', text)
    out = []
    for b in blocks:
        if 'server_name' not in b:
            out.append(b); continue
        tls = 'listen 443' in b
        add = ['  access_log /var/log/nginx/access.log noargs;' + MARK]
        if tls:
            add.append('  http2 on;' + MARK)
            if name != 'motonav-id':  # Keycloak sends its own HSTS
                add.append(HSTS)
            if name == 'motonav':
                # the upgrade page: a block with add_header lines inherits none from above, so they are repeated in it
                b = re.sub(r'(location = /upgrade\.html \{ root /var/www/motonav; internal;)[^}]*\}',
                           r'\1 add_header Cache-Control no-store always; add_header Retry-After 30 always;'
                           r' add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;'
                           r' add_header X-Content-Type-Options nosniff always; add_header X-Frame-Options DENY always;'
                           r' add_header Referrer-Policy no-referrer always; }', b)
                # the follow link is open to anyone who holds it: its data address gets a limit of its own
                m = re.search(r'(?m)^\s*location / \{ ([^\n]*) \}\s*$', b)
                if m:
                    add.append('  location /api/follow/ { limit_req zone=follow burst=30 nodelay; ' + m.group(1) + ' }' + MARK)
            if name == 'motonav-id':
                add.append('  location = / { return 302 https://%s/; }' % domain + MARK)
                add.append('  location = /robots.txt { default_type text/plain; return 200 "User-agent: *\nDisallow: /\n"; }' + MARK)
        elif name == 'motonav-www':
            b = b.replace('return 301 https://$host$request_uri;', 'return 301 https://%s$request_uri;' % domain)
        b = re.sub(r'(?m)^(\s*server_name [^\n]*\n)', lambda m: m.group(1) + '\n'.join(add) + '\n', b, count=1)
        out.append(b)
    open(name, 'w').write(''.join(out))
PY
if nginx -t; then
  systemctl reload nginx; rm -f motonav.bak motonav-id.bak motonav-www.bak; echo "nginx: hardened"
else
  for f in motonav motonav-id motonav-www; do mv -f "$f.bak" "$f"; done
  echo "nginx refused the change: the sites are back as they were" >&2; exit 1
fi
