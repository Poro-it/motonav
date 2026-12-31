#!/usr/bin/env bash
# Splits rights on the MotoNav server (audit SEC-006). Run once, as root, with
# the new admin password on stdin (it is never in a file or on a command line):
#   ... | sudo bash split-users.sh            (see ops.sh on the PC)
#
# After it:
#   - ops       the admin account: same SSH key as deploy, sudo asks for its password
#               (KeePass "motonav server ops sudo"). Everything that is not a deploy.
#   - deploy    may only: restart the app, read its journal, prune old releases,
#               read the nginx log (group adm). No other root rights.
#   - graphhopper  runs the routing engine; it owns the routing data. The app user
#               (motonav) can no longer write the engine's files, nor the engine the app's.
#   - releases  are written by deploy and only readable by the app, except .next/cache.
#
# Steps run in order and the narrowing of deploy comes last, after ops is checked,
# so a failure never leaves the box without a way in.
set -euo pipefail
STEP="${1:-all}"

users() {
  read -r PW
  [ "${#PW}" -ge 20 ] || { echo "password too short"; exit 1; }
  id ops >/dev/null 2>&1 || useradd -m -s /bin/bash ops
  usermod -aG sudo,adm ops
  echo "ops:$PW" | chpasswd
  install -d -m 700 -o ops -g ops /home/ops/.ssh
  install -m 600 -o ops -g ops /home/deploy/.ssh/authorized_keys /home/ops/.ssh/authorized_keys
  echo "ops ready"
}

engine() {
  id graphhopper >/dev/null 2>&1 || useradd -r -M -s /usr/sbin/nologin -d /srv/motonav/routing-data graphhopper
  chown -R graphhopper:graphhopper /srv/motonav/routing-data
  chmod 2755 /srv/motonav/routing-data
  # custom models: read by the engine, written only by root (push scripts)
  chown -R root:graphhopper /srv/motonav/routing
  chmod -R u=rwX,g=rX,o=rX /srv/motonav/routing
  mkdir -p /etc/systemd/system/motonav-gh@.service.d
  cat > /etc/systemd/system/motonav-gh@.service.d/user.conf <<'EOF'
[Service]
User=graphhopper
Group=graphhopper
EOF
  systemctl daemon-reload
  echo "engine user set; restart motonav-gh@north to use it"
}

releases() {
  # the prune step deploy may run as root: only old release folders, never the current one
  cat > /usr/local/sbin/motonav-prune-releases <<'EOF'
#!/usr/bin/env bash
# Keeps the five newest app releases (run by deploy through sudo).
set -euo pipefail
cd /srv/motonav/releases
CUR="$(basename "$(readlink -f /srv/motonav/current)")"
ls -1d */ | tr -d / | grep -E '^[0-9]{8}-[0-9]{6}$' | sort | head -n -5 | while read -r r; do
  [ "$r" = "$CUR" ] || rm -rf -- "/srv/motonav/releases/$r"
done
EOF
  chmod 755 /usr/local/sbin/motonav-prune-releases
  # new releases belong to deploy; the app reads them through its group
  chown deploy:motonav /srv/motonav/releases
  chmod 2755 /srv/motonav/releases
  echo "prune script and releases folder set"
}

narrow() {
  # check ops first: it must exist with sudo and a key, or deploy keeps its rights
  id ops >/dev/null && id -nG ops | grep -qw sudo && [ -s /home/ops/.ssh/authorized_keys ] || { echo "ops not ready: deploy left as it was"; exit 1; }
  usermod -aG adm deploy
  gpasswd -d deploy sudo >/dev/null 2>&1 || true
  cat > /etc/sudoers.d/deploy.new <<'EOF'
# deploy: app releases only (infra/server/split-users.sh). Admin work: ops.
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart motonav, /usr/bin/journalctl -u motonav -n 20 --no-pager, /usr/local/sbin/motonav-prune-releases
EOF
  chmod 440 /etc/sudoers.d/deploy.new
  visudo -cf /etc/sudoers.d/deploy.new
  mv /etc/sudoers.d/deploy.new /etc/sudoers.d/deploy
  echo "deploy narrowed"
}

case "$STEP" in
  users) users ;;
  engine) engine ;;
  releases) releases ;;
  narrow) narrow ;;
  *) echo "usage: split-users.sh users|engine|releases|narrow"; exit 1 ;;
esac
