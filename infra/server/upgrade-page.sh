#!/usr/bin/env bash
# The page visitors see while the app is restarting or the server is being
# worked on (run from Git Bash on the PC; safe to run again).
#
#   - the app does not answer (a deploy, a crash): nginx shows upgrade.html
#     in place of its bare "502 Bad Gateway", with the same status code
#   - planned work: `sudo touch /var/www/motonav/down` on the server shows it
#     for every address until the file is removed again
set -euo pipefail
HOST="${MOTONAV_OPS:-ops@145.225.68.39}"
KEY="${MOTONAV_KEY:-$HOME/.ssh/id_ed25519_upcloud}"
HERE="$(cd "$(dirname "$0")" && pwd)"
# the page goes up as ops, without root; the root steps run through as-root.sh (split-users.sh)
ssh -i "$KEY" "$HOST" 'cat > ~/upgrade.html' < "$HERE/upgrade.html"
"$HERE/as-root.sh" <<'REMOTE'
set -euo pipefail
install -d -m 755 /var/www/motonav && install -m 644 /home/ops/upgrade.html /var/www/motonav/upgrade.html && rm -f /home/ops/upgrade.html
F=/etc/nginx/sites-available/motonav
L=/etc/nginx/conf.d/motonav-limits.conf
# copies of both files as they were, to put back if nginx does not accept the new ones
BAK="/root/motonav.nginx.bak-$(date +%s)"
sudo cp "$F" "$BAK" 2>/dev/null || { BAK="/etc/nginx/motonav.bak-$(date +%s)"; sudo cp "$F" "$BAK"; }
LBAK=""
if sudo test -f "$L"; then LBAK="$BAK.limits"; sudo cp "$L" "$LBAK"; fi
if ! sudo grep -q 'mn-upgrade' "$F"; then
  # into the first server block (the one that serves the site), right after its name
  sudo sed -i '0,/server_name motonav.app;/s||server_name motonav.app;\n  error_page 502 503 504 /upgrade.html; # mn-upgrade\n  location = /upgrade.html { root /var/www/motonav; internal; add_header Cache-Control no-store always; add_header Retry-After 30 always; } # mn-upgrade\n  if (-f /var/www/motonav/down) { return 503; } # mn-upgrade|' "$F"
fi
# A rate-limited call must not look like the server being down: it answers 429, which the upgrade page does not take over.
sudo grep -q 'limit_req_status' "$L" 2>/dev/null || echo 'limit_req_status 429;' | sudo tee -a "$L" >/dev/null
if ! sudo nginx -t; then
  # nginx keeps running on its old settings; put the files back so the next reload or restart does not fail
  sudo cp "$BAK" "$F"
  if [ -n "$LBAK" ]; then sudo cp "$LBAK" "$L"; else sudo rm -f "$L"; fi
  echo "nginx did not accept the change: the old settings are back, nothing was installed" >&2
  exit 1
fi
sudo systemctl reload nginx
echo "upgrade page installed"
REMOTE
