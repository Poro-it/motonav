#!/usr/bin/env bash
# Builds an engine-only box for the MotoNav cluster on a fresh Ubuntu 26.04.
# Run as root; safe to run again.
#
#   APP_IP=10.0.0.2 BIND=10.0.0.3 bash setup-engine.sh
#
#   APP_IP  the app box's address on the private network: the only one let in
#   BIND    this box's own address on the private network: the engine listens there
#
# What ends up running: motonav-gh@north, the routing engine, on BIND:8989.
# Nothing here is public: the firewall lets in SSH, and the engine's port from
# the app box only. The map arrives with push-engine.sh. The app box then
# lists this engine in GRAPHHOPPER_URL (app/lib/routing.ts shares the routes).
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
: "${APP_IP:?set APP_IP to the app box's private address}"
: "${BIND:?set BIND to this box's private address}"

echo "== packages"
apt-get update -q
apt-get upgrade -yq
apt-get install -yq openjdk-21-jre-headless ufw fail2ban unattended-upgrades curl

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
install -d -o motonav -g motonav /srv/motonav /srv/motonav/routing /srv/motonav/routing-data
usermod -aG motonav deploy
chmod 2775 /srv/motonav /srv/motonav/routing /srv/motonav/routing-data

echo "== firewall"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow OpenSSH >/dev/null
ufw allow from "$APP_IP" to "$BIND" port 8989 proto tcp >/dev/null
ufw --force enable >/dev/null
systemctl enable --now fail2ban >/dev/null
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF

echo "== routing engine"
install -d -m 750 -o root -g motonav /etc/motonav
# A box with nothing but the engine: most of its memory is left to hold the map.
[ -f /etc/motonav/gh-north.env ] || printf 'PORT=8989
HEAP=6g
STORE=MMAP
BIND=%s
' "$BIND" > /etc/motonav/gh-north.env
cat > /usr/local/bin/motonav-gh <<'CONF'
#!/usr/bin/env bash
# Starts GraphHopper for one map from its prepared graph (no map import here).
set -euo pipefail
REGION="$1"
DATA=/srv/motonav/routing-data
CONFIG="/run/motonav-gh/config-$REGION.yml"
sed -e "s/port: 8989/port: $PORT/" -e "s/port: 8990/port: $((PORT + 1))/" -e "s/bind_host: 0.0.0.0/bind_host: ${BIND:-127.0.0.1}/" -e "s/default_type: RAM_STORE/default_type: ${STORE:-RAM_STORE}/" /srv/motonav/routing/config.yml > "$CONFIG"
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
After=network-online.target
Wants=network-online.target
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
systemctl daemon-reload
systemctl enable motonav-gh@north >/dev/null 2>&1 || true
echo "== done. Next, from the PC: push-engine.sh deploy@<this box>, then add http://$BIND:8989 to GRAPHHOPPER_URL on the app box."
