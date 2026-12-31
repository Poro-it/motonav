#!/usr/bin/env bash
# Builds the MotoNav server on a fresh Ubuntu 26.04 box. Run as root; safe to run again.
#
#   What ends up running (all on 127.0.0.1, nginx in front):
#     motonav            the app (Next.js)            :3300   https://motonav.app
#     keycloak           sign-in                      :8180   https://id.motonav.app (login pages only)
#     motonav-gh@north   routing, every country in one map :8989
#                        (Sweden, Norway, Denmark: admins only for now)
#     postgresql         app + Keycloak databases     :5432
#   Secrets are made here and stay in /etc/motonav (root only).
#   The app's code arrives with deploy.sh, the map data with push-data.sh.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
DOMAIN="${DOMAIN:-motonav.app}"
ID_DOMAIN="${ID_DOMAIN:-id.$DOMAIN}"
KC_VERSION=26.0.7

echo "== packages"
apt-get update -q
apt-get upgrade -yq
apt-get install -yq nginx postgresql openjdk-21-jre-headless nodejs npm ufw fail2ban unattended-upgrades certbot python3-certbot-nginx curl openssl

echo "== swap"
if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== users"
if ! id deploy >/dev/null 2>&1; then
  adduser --disabled-password --gecos "" deploy >/dev/null
  usermod -aG sudo deploy
  install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
  install -m 600 -o deploy -g deploy /root/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
  echo 'deploy ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/deploy && chmod 440 /etc/sudoers.d/deploy
fi
id motonav >/dev/null 2>&1 || adduser --system --group --home /srv/motonav --no-create-home motonav >/dev/null
id keycloak >/dev/null 2>&1 || adduser --system --group --home /opt/keycloak --no-create-home keycloak >/dev/null
install -d -o motonav -g motonav /srv/motonav /srv/motonav/releases /srv/motonav/user-data /srv/motonav/data /srv/motonav/routing /srv/motonav/routing-data
# deploy unpacks and builds releases, so it shares the motonav group
usermod -aG motonav deploy
chmod 2775 /srv/motonav /srv/motonav/releases /srv/motonav/data /srv/motonav/routing /srv/motonav/routing-data

echo "== firewall"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
systemctl enable --now fail2ban >/dev/null
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF

echo "== secrets"
install -d -m 750 -o root -g motonav /etc/motonav
gen() { openssl rand -base64 48 | tr -d '/+=\n' | cut -c1-40; }
if [ ! -f /etc/motonav/secrets.env ]; then
  umask 077
  cat > /etc/motonav/secrets.env <<CONF
DB_PASS=$(gen)
KC_DB_PASS=$(gen)
KC_ADMIN_PASS=$(gen)
AUTH_SECRET=$(gen)$(gen)
CONF
  umask 022
fi
chmod 600 /etc/motonav/secrets.env
# added later: the token the vault copy of bugs and wishes reads with
grep -q '^FEEDBACK_TOKEN=' /etc/motonav/secrets.env || echo "FEEDBACK_TOKEN=$(gen)$(gen)" >> /etc/motonav/secrets.env
. /etc/motonav/secrets.env

echo "== postgres"
systemctl enable --now postgresql >/dev/null
role() { sudo -u postgres psql -qtc "SELECT 1 FROM pg_roles WHERE rolname='$1'" | grep -q 1 || sudo -u postgres psql -qc "CREATE ROLE $1 LOGIN"; sudo -u postgres psql -qc "ALTER ROLE $1 PASSWORD '$2'"; }
base() { sudo -u postgres psql -qtc "SELECT 1 FROM pg_database WHERE datname='$1'" | grep -q 1 || sudo -u postgres psql -qc "CREATE DATABASE $1 OWNER $1"; }
role motonav "$DB_PASS"; base motonav
role keycloak "$KC_DB_PASS"; base keycloak

echo "== keycloak"
if [ ! -d /opt/keycloak-$KC_VERSION ]; then
  curl -fsSL "https://github.com/keycloak/keycloak/releases/download/$KC_VERSION/keycloak-$KC_VERSION.tar.gz" | tar -xz -C /opt
fi
ln -sfn /opt/keycloak-$KC_VERSION /opt/keycloak
cat > /opt/keycloak/conf/keycloak.conf <<CONF
db=postgres
db-url=jdbc:postgresql://localhost/keycloak
db-username=keycloak
db-password=$KC_DB_PASS
hostname=https://$ID_DOMAIN
http-enabled=true
http-host=127.0.0.1
http-port=8180
proxy-headers=xforwarded
health-enabled=true
# Sign-in events (a failed sign-in names the address and the IP) stay out of the system journal;
# repeated failures are still locked out by Keycloak's own brute-force protection.
log-level=INFO,org.keycloak.events:error
CONF
chmod 640 /opt/keycloak/conf/keycloak.conf
chown -R keycloak:keycloak /opt/keycloak-$KC_VERSION
sudo -u keycloak /opt/keycloak/bin/kc.sh build >/dev/null
cat > /etc/motonav/keycloak.env <<CONF
KC_BOOTSTRAP_ADMIN_USERNAME=admin
KC_BOOTSTRAP_ADMIN_PASSWORD=$KC_ADMIN_PASS
JAVA_OPTS_KC_HEAP=-Xms256m -Xmx768m
CONF
chmod 600 /etc/motonav/keycloak.env
cat > /etc/systemd/system/keycloak.service <<'CONF'
[Unit]
Description=Keycloak (MotoNav sign-in)
After=network.target postgresql.service
Wants=postgresql.service

[Service]
User=keycloak
Group=keycloak
EnvironmentFile=/etc/motonav/keycloak.env
ExecStart=/opt/keycloak/bin/kc.sh start --optimized
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
CONF

echo "== routing engines"
# One engine holds every country. Port, memory and storage are in
# /etc/motonav/gh-north.env. STORE=MMAP reads the map from disk as rides need
# it; STORE=RAM_STORE loads all of it (faster, and HEAP must then hold it).
[ -f /etc/motonav/gh-north.env ] || printf 'PORT=8989
HEAP=6g
STORE=MMAP
' > /etc/motonav/gh-north.env
cat > /usr/local/bin/motonav-gh <<'CONF'
#!/usr/bin/env bash
# Starts GraphHopper for one map from its prepared graph (no map import here).
set -euo pipefail
REGION="$1"
DATA=/srv/motonav/routing-data
CONFIG="/run/motonav-gh/config-$REGION.yml"
sed -e "s/port: 8989/port: $PORT/" -e "s/port: 8990/port: $((PORT + 1))/" -e "s/bind_host: 0.0.0.0/bind_host: 127.0.0.1/" -e "s/default_type: RAM_STORE/default_type: ${STORE:-RAM_STORE}/" /srv/motonav/routing/config.yml > "$CONFIG"
# The graph was built with the exact borders, and loads only with the same file.
AREAS=()
[ -d "$DATA/areas" ] && AREAS=(-Ddw.graphhopper.custom_areas.directory="$DATA/areas")
cd "$DATA"
exec java -Xmx"$HEAP" -Xms512m -XX:+ExitOnOutOfMemoryError "${AREAS[@]}" \
  -Ddw.graphhopper.graph.location="$DATA/graph-$REGION-scored" \
  -Ddw.graphhopper.custom_models.directory=/srv/motonav/routing \
  -jar "$DATA/graphhopper-web-11.1.jar" server "$CONFIG"
CONF
chmod 755 /usr/local/bin/motonav-gh
cat > /etc/systemd/system/motonav-gh@.service <<'CONF'
[Unit]
Description=MotoNav routing engine (%i)
After=network.target
ConditionPathExists=/srv/motonav/routing-data/graph-%i-scored

[Service]
User=motonav
Group=motonav
EnvironmentFile=/etc/motonav/gh-%i.env
RuntimeDirectory=motonav-gh
RuntimeDirectoryPreserve=yes
ExecStart=/usr/local/bin/motonav-gh %i
Restart=on-failure
RestartSec=10
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
# GraphHopper takes a lock file inside the graph folder
ReadWritePaths=/srv/motonav/routing-data

[Install]
WantedBy=multi-user.target
CONF

echo "== app"
cat > /etc/motonav/app.env <<CONF
NODE_ENV=production
APP_URL=https://$DOMAIN
KEYCLOAK_URL=http://127.0.0.1:8180
KEYCLOAK_PUBLIC_URL=https://$ID_DOMAIN
DATABASE_URL=postgres://motonav:$DB_PASS@127.0.0.1/motonav
AUTH_SECRET=$AUTH_SECRET
GRAPHHOPPER_URL=http://127.0.0.1:8989
FEEDBACK_TOKEN=$FEEDBACK_TOKEN
CONF
# Several copies of the app (later): put APP_COPIES=<n> here, the same on every copy. Each copy
# then takes 1/n of the engine places, and group-ride positions pass between the copies through
# Postgres LISTEN/NOTIFY (lib/groupPos.ts). Then also change the privacy page's group-ride row:
# positions are passed between copies, still never written to a table.
# SMTP_* lines in secrets.env (added by hand, see the vault note) switch invitations to email
grep -q '^SMTP_HOST=' /etc/motonav/secrets.env && echo 'INVITE_BY_MAIL=1' >> /etc/motonav/app.env
# the app sends its own notices (a new rider) through the same mail server, to NOTIFY_TO
grep -q '^SMTP_HOST=' /etc/motonav/secrets.env && { grep -E '^SMTP_(HOST|PORT|USER|PASS|FROM)=' /etc/motonav/secrets.env; echo "NOTIFY_TO=info@$DOMAIN"; } >> /etc/motonav/app.env
chown root:motonav /etc/motonav/app.env && chmod 640 /etc/motonav/app.env
cat > /etc/systemd/system/motonav.service <<'CONF'
[Unit]
Description=MotoNav app
After=network.target postgresql.service
ConditionPathExists=/srv/motonav/current

[Service]
User=motonav
Group=motonav
WorkingDirectory=/srv/motonav/current
EnvironmentFile=/etc/motonav/app.env
ExecStart=/usr/bin/node node_modules/next/dist/bin/next start -p 3300 -H 127.0.0.1
Restart=on-failure
RestartSec=3
MemoryMax=1500M
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/srv/motonav/user-data /srv/motonav/releases

[Install]
WantedBy=multi-user.target
CONF
systemctl daemon-reload
systemctl enable keycloak motonav motonav-gh@north >/dev/null 2>&1
systemctl restart keycloak

[ -f "$(dirname "$0")/motonav-keycloak" ] && install -m 750 "$(dirname "$0")/motonav-keycloak" /usr/local/bin/motonav-keycloak

echo "== nginx"
cat > /etc/nginx/conf.d/motonav-limits.conf <<'CONF'
# Route planning is heavy: a handful a minute per address, with room for a burst of slider moves.
limit_req_zone $binary_remote_addr zone=plan:10m rate=40r/m;
limit_req_zone $binary_remote_addr zone=signin:10m rate=20r/m;
CONF
site() { # name, server_name, body
  cat > "/etc/nginx/sites-available/$1" <<CONF
server {
  listen 80;
  listen [::]:80;
  server_name $2;
$3
}
CONF
  ln -sfn "/etc/nginx/sites-available/$1" "/etc/nginx/sites-enabled/$1"
}
PROXY='proxy_set_header Host $host; proxy_set_header X-Forwarded-Host $host; proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; proxy_http_version 1.1;'
# certbot rewrites these files to add TLS; on a second run they are left as certbot made them
if ! grep -qs 'managed by Certbot' /etc/nginx/sites-available/motonav; then
site motonav "$DOMAIN" "
  client_max_body_size 12m;
  gzip on; gzip_types application/json application/javascript text/css image/svg+xml;
  add_header X-Content-Type-Options nosniff always;
  add_header Referrer-Policy strict-origin-when-cross-origin always;
  add_header X-Frame-Options DENY always;
  location = /api/route { limit_req zone=plan burst=30 nodelay; proxy_pass http://127.0.0.1:3300; $PROXY proxy_read_timeout 180s; }
  location /api/auth/ { limit_req zone=signin burst=20 nodelay; proxy_pass http://127.0.0.1:3300; $PROXY }
  location = /api/join { limit_req zone=signin burst=10 nodelay; proxy_pass http://127.0.0.1:3300; $PROXY }
  location / { proxy_pass http://127.0.0.1:3300; $PROXY proxy_read_timeout 60s; }"
fi
if ! grep -qs 'managed by Certbot' /etc/nginx/sites-available/motonav-id; then
site motonav-id "$ID_DOMAIN" "
  add_header X-Content-Type-Options nosniff always;
  # Only what signing in needs. The admin console and the master realm are not public:
  # reach them through an SSH tunnel (ssh -L 8181:127.0.0.1:8180).
  location ~ ^/realms/master { return 404; }
  location ~ ^/(realms|resources)/ { limit_req zone=signin burst=40 nodelay; proxy_pass http://127.0.0.1:8180; $PROXY proxy_buffer_size 16k; proxy_buffers 8 16k; }
  location / { return 404; }"
fi
# www only sends people to the bare name. It still needs its own certificate:
# browsers refuse any .app address without one.
if ! grep -qs 'managed by Certbot' /etc/nginx/sites-available/motonav-www; then
site motonav-www "www.$DOMAIN" "
  return 301 https://$DOMAIN\$request_uri;"
fi
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

echo "== certificates"
if [ ! -d "/etc/letsencrypt/live/$DOMAIN" ]; then
  certbot --nginx -d "$DOMAIN" -d "$ID_DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect
fi
if [ ! -d "/etc/letsencrypt/live/www.$DOMAIN" ]; then
  certbot --nginx -d "www.$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect
fi
# once TLS is there: HSTS, HTTP/2, logs without query strings (see nginx-harden.sh)
bash "$(dirname "$0")/nginx-harden.sh" "$DOMAIN"

echo "== waiting for Keycloak"
for i in $(seq 1 60); do curl -sf -o /dev/null http://127.0.0.1:8180/realms/master && break; sleep 3; done
curl -sf -o /dev/null http://127.0.0.1:8180/realms/master && echo "Keycloak is up" || echo "Keycloak is NOT answering: journalctl -u keycloak"
echo "== done. Next: push-data.sh, deploy.sh, then keycloak-setup."
