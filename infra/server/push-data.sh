#!/usr/bin/env bash
# Sends the map data to the server (run from Git Bash on the PC). Needed once,
# and again whenever a map is rebuilt:
#   - prepared routing graphs and the GraphHopper jar (from WSL ~/moto-nav-data)
#   - routing/config.yml, moto.json and moto_rough.json
#   - app/data (fuel stations, sights, places, scenery)
set -euo pipefail
HOST="${MOTONAV_HOST:-deploy@145.225.68.39}"
KEY="${MOTONAV_KEY:-$HOME/.ssh/id_ed25519_upcloud}"
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
SSH=(ssh -i "$KEY" "$HOST")
# The folders on the server belong to the service user, so everything is
# unpacked with sudo. The graphs go to a side folder first and are swapped in
# with the engines stopped: routing is down for the swap, not for the upload.
echo "routing graphs..."
"${SSH[@]}" 'sudo rm -rf /srv/motonav/routing-data/incoming && sudo mkdir -p /srv/motonav/routing-data/incoming'
wsl.exe -e bash -c 'tar -C ~/moto-nav-data -cf - graphhopper-web-11.1.jar graph-estonia-scored graph-finland-scored' | "${SSH[@]}" 'sudo tar -C /srv/motonav/routing-data/incoming -xf - --no-same-owner'
echo "routing config..."
tar -C "$HERE/routing" -cf - config.yml moto.json moto_rough.json | "${SSH[@]}" 'sudo tar -C /srv/motonav/routing -xf - --no-same-owner'
echo "app data..."
(cd "$HERE/app/data" && tar -cf - *) | "${SSH[@]}" 'sudo tar -C /srv/motonav/data -xf - --no-same-owner'
echo "swapping the graphs in..."
"${SSH[@]}" 'set -e; D=/srv/motonav/routing-data
sudo systemctl stop motonav-gh@estonia motonav-gh@finland
for g in graph-estonia-scored graph-finland-scored; do sudo rm -rf $D/$g; sudo mv $D/incoming/$g $D/$g; done
sudo mv -f $D/incoming/graphhopper-web-11.1.jar $D/; sudo rmdir $D/incoming
sudo chown -R motonav:motonav $D /srv/motonav/routing /srv/motonav/data
sudo systemctl start motonav-gh@estonia motonav-gh@finland
du -sh $D /srv/motonav/data'
