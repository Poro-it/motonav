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
wsl.exe -e bash -c 'tar -C ~/moto-nav-data -cf - graphhopper-web-11.1.jar graph-north-scored areas' | "${SSH[@]}" 'sudo tar -C /srv/motonav/routing-data/incoming -xf - --no-same-owner'
echo "routing config..."
tar -C "$HERE/routing" -cf - config.yml moto.json moto_rough.json | "${SSH[@]}" 'sudo tar -C /srv/motonav/routing -xf - --no-same-owner'
echo "app data..."
# Only the countries in the map on the server: files of a country still being
# built stay on the PC. Sweden, Norway and Denmark are there but closed: the
# app lets only admins use them (COUNTRIES in app/lib/routing.ts).
LIVE="estonia latvia lithuania finland sweden norway denmark"
(cd "$HERE/app/data" && tar -cf - $(for c in $LIVE; do ls *-"$c".json; echo "scenery/$c"; done)) | "${SSH[@]}" 'sudo tar -C /srv/motonav/data -xf - --no-same-owner'
echo "swapping the graphs in..."
"${SSH[@]}" 'set -e; D=/srv/motonav/routing-data
# One engine for every country took over from the engines per region. Send
# the data before deploying the app that expects it: the older app works on
# the one engine too, the newer app does not work on the old three.
[ -f /etc/motonav/gh-north.env ] || printf "PORT=8989
HEAP=3g
STORE=MMAP
" | sudo tee /etc/motonav/gh-north.env >/dev/null
# the start script learns the storage setting, where it does not know it yet
sudo grep -q "default_type" /usr/local/bin/motonav-gh || sudo sed -i "s|-e \"s/bind_host: 0.0.0.0/bind_host: 127.0.0.1/\"|& -e \"s/default_type: RAM_STORE/default_type: \${STORE:-RAM_STORE}/\"|" /usr/local/bin/motonav-gh
sudo sed -i -e "/^GRAPHHOPPER_URL_FI=/d" -e "/^GRAPHHOPPER_URL_NORDIC=/d" /etc/motonav/app.env
for old in estonia baltic finland nordic; do
  sudo systemctl disable --now motonav-gh@$old 2>/dev/null || true
  sudo rm -rf $D/graph-$old-scored /etc/motonav/gh-$old.env
done
sudo systemctl enable motonav-gh@north 2>/dev/null
sudo systemctl stop motonav-gh@north
sudo rm -rf $D/graph-north-scored; sudo mv $D/incoming/graph-north-scored $D/graph-north-scored
# the exact borders the graph was built with: the engine refuses the graph without them
sudo rm -rf $D/areas; sudo mv $D/incoming/areas $D/areas
sudo grep -q custom_areas /usr/local/bin/motonav-gh || sudo sed -i "s|-Xms512m|-Xms512m -Ddw.graphhopper.custom_areas.directory=$D/areas|" /usr/local/bin/motonav-gh
sudo mv -f $D/incoming/graphhopper-web-11.1.jar $D/; sudo rmdir $D/incoming
sudo chown -R motonav:motonav $D /srv/motonav/routing /srv/motonav/data
sudo systemctl start motonav-gh@north
du -sh $D /srv/motonav/data'
