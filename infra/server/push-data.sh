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
wsl.exe -e bash -c 'tar -C ~/moto-nav-data -cf - graphhopper-web-11.1.jar graph-baltic-scored graph-finland-scored' | "${SSH[@]}" 'sudo tar -C /srv/motonav/routing-data/incoming -xf - --no-same-owner'
echo "routing config..."
tar -C "$HERE/routing" -cf - config.yml moto.json moto_rough.json | "${SSH[@]}" 'sudo tar -C /srv/motonav/routing -xf - --no-same-owner'
echo "app data..."
# Only the countries that are live: files of a country still being built
# (or not open to riders) stay on the PC.
LIVE="estonia latvia lithuania finland"
(cd "$HERE/app/data" && tar -cf - $(for c in $LIVE; do ls *-"$c".json; echo "scenery/$c"; done)) | "${SSH[@]}" 'sudo tar -C /srv/motonav/data -xf - --no-same-owner'
echo "swapping the graphs in..."
"${SSH[@]}" 'set -e; D=/srv/motonav/routing-data
# Estonia alone became the Baltic map (Estonia, Latvia, Lithuania) on the same port.
[ -f /etc/motonav/gh-baltic.env ] || printf "PORT=8989\nHEAP=4g\n" | sudo tee /etc/motonav/gh-baltic.env >/dev/null
sudo systemctl disable --now motonav-gh@estonia 2>/dev/null || true
sudo rm -rf $D/graph-estonia-scored
sudo systemctl enable motonav-gh@baltic 2>/dev/null
sudo systemctl stop motonav-gh@baltic motonav-gh@finland
for g in graph-baltic-scored graph-finland-scored; do sudo rm -rf $D/$g; sudo mv $D/incoming/$g $D/$g; done
sudo mv -f $D/incoming/graphhopper-web-11.1.jar $D/; sudo rmdir $D/incoming
sudo chown -R motonav:motonav $D /srv/motonav/routing /srv/motonav/data
sudo systemctl start motonav-gh@baltic motonav-gh@finland
du -sh $D /srv/motonav/data'
