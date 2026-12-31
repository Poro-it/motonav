#!/usr/bin/env bash
# Sends the map to one engine-only box of the cluster and puts it to work
# (run from Git Bash on the PC):
#
#   ./push-engine.sh deploy@<engine box's public address>
#
# The other engines go on answering meanwhile: the app passes over an engine
# that is silent. Push to one box at a time, and to every box, so that all of
# them hold the same map: the line "map:" at the end must be the same on each.
set -euo pipefail
HOST="${1:?usage: push-engine.sh deploy@host}"
KEY="${MOTONAV_KEY:-$HOME/.ssh/id_ed25519_upcloud}"
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
SSH=(ssh -i "$KEY" "$HOST")
echo "routing graph to $HOST..."
"${SSH[@]}" 'sudo rm -rf /srv/motonav/routing-data/incoming && sudo mkdir -p /srv/motonav/routing-data/incoming'
wsl.exe -e bash -c 'tar -C ~/moto-nav-data -cf - graphhopper-web-11.1.jar graph-north-scored areas' | "${SSH[@]}" 'sudo tar -C /srv/motonav/routing-data/incoming -xf - --no-same-owner'
echo "routing config..."
tar -C "$HERE/routing" -cf - config.yml moto.json moto_rough.json | "${SSH[@]}" 'sudo tar -C /srv/motonav/routing -xf - --no-same-owner'
echo "swapping the graph in..."
"${SSH[@]}" 'set -e; D=/srv/motonav/routing-data
. /etc/motonav/gh-north.env
sudo systemctl stop motonav-gh@north 2>/dev/null || true
sudo rm -rf $D/graph-north-scored $D/areas
sudo mv $D/incoming/graph-north-scored $D/graph-north-scored
sudo mv $D/incoming/areas $D/areas
sudo mv -f $D/incoming/graphhopper-web-11.1.jar $D/; sudo rmdir $D/incoming
sudo chown -R motonav:motonav $D /srv/motonav/routing
sudo systemctl enable motonav-gh@north >/dev/null 2>&1
sudo systemctl start motonav-gh@north
for i in $(seq 1 90); do curl -sf -o /dev/null "http://${BIND:-127.0.0.1}:$PORT/health" && break; sleep 2; done
curl -sf -o /dev/null -w "engine answers: %{http_code}\n" "http://${BIND:-127.0.0.1}:$PORT/health" || { echo "ENGINE DOES NOT ANSWER"; sudo journalctl -u motonav-gh@north -n 20 --no-pager; exit 1; }
curl -s -o /dev/null -w "Helsinki-Tampere: %{http_code} in %{time_total}s\n" "http://${BIND:-127.0.0.1}:$PORT/route?point=60.17,24.94&point=61.5,23.76&profile=moto&calc_points=false"
echo "map: $(sudo sha256sum $D/graph-north-scored/properties | cut -c1-16) $(du -sh $D/graph-north-scored | cut -f1)"'
