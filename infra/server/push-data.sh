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
echo "routing graphs..."
wsl.exe -e bash -c 'tar -C ~/moto-nav-data -cf - graphhopper-web-11.1.jar graph-estonia-scored graph-finland-scored' | "${SSH[@]}" 'tar -C /srv/motonav/routing-data -xf - --no-same-owner'
echo "routing config..."
tar -C "$HERE/routing" -cf - config.yml moto.json moto_rough.json | "${SSH[@]}" 'tar -C /srv/motonav/routing -xf - --no-same-owner'
echo "app data..."
(cd "$HERE/app/data" && tar -cf - *) | "${SSH[@]}" 'tar -C /srv/motonav/data -xf - --no-same-owner'
"${SSH[@]}" 'sudo chown -R motonav:motonav /srv/motonav/routing-data /srv/motonav/routing /srv/motonav/data && sudo systemctl restart motonav-gh@estonia motonav-gh@finland && du -sh /srv/motonav/routing-data /srv/motonav/data'
