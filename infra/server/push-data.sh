#!/usr/bin/env bash
# Sends the map data to the server (run from Git Bash on the PC). Needed once,
# and again whenever a map is rebuilt:
#   - prepared routing graphs and the GraphHopper jar (from WSL ~/moto-nav-data)
#   - routing/config.yml, moto.json and moto_rough.json
#   - app/data (fuel stations, sights, places, scenery)
# This is the app box, which also runs an engine. The engine-only boxes of the
# cluster get the same map with push-engine.sh, one box at a time, after this.
set -euo pipefail
# Uploads go to the ops account's home without root; the swap runs as root through
# as-root.sh (split-users.sh: deploy has no root rights, ops' sudo asks for a password).
HOST="${MOTONAV_OPS:-ops@145.225.68.39}"
KEY="${MOTONAV_KEY:-$HOME/.ssh/id_ed25519_upcloud}"
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
SSH=(ssh -i "$KEY" "$HOST")
# Everything is unpacked into ~/incoming first, as ops; the graphs are swapped in
# with the engine stopped: routing is down for the swap, not for the upload.
# SWAP_ONLY=1: the upload is already in ~/incoming (an earlier run stopped before the swap).
if [ -z "${SWAP_ONLY:-}" ]; then
echo "routing graphs..."
"${SSH[@]}" 'rm -rf ~/incoming && mkdir -p ~/incoming/routing-data ~/incoming/routing ~/incoming/data'
wsl.exe -e bash -c 'tar -C ~/moto-nav-data -cf - graphhopper-web-11.1.jar graph-north-scored areas' | "${SSH[@]}" 'tar -C ~/incoming/routing-data -xf - --no-same-owner'
echo "routing config..."
tar -C "$HERE/routing" -cf - config.yml moto.json moto_rough.json | "${SSH[@]}" 'tar -C ~/incoming/routing -xf - --no-same-owner'
echo "app data..."
# Only the countries in the map on the server: files of a country still being
# built stay on the PC. Every country but Estonia, Latvia, Lithuania and Finland is there but closed: the
# app lets only admins use them (COUNTRIES in app/lib/routing.ts).
LIVE="estonia latvia lithuania finland sweden norway denmark poland germany czech-republic austria switzerland liechtenstein belgium netherlands luxembourg france spain portugal italy slovenia croatia bosnia-herzegovina montenegro serbia kosovo macedonia albania greece bulgaria romania moldova hungary slovakia ukraine turkey"
(cd "$HERE/app/data" && tar -cf - $(for c in $LIVE; do ls *-"$c".json; echo "scenery/$c"; done)) | "${SSH[@]}" 'tar -C ~/incoming/data -xf - --no-same-owner'
fi
# Routing is down for the swap (a few minutes while the graph loads): wait for five minutes in
# which nobody planned or rode (QUIET_WAIT_MIN, default 120). If none comes, stop here; the
# upload stays in ~/incoming and SWAP_ONLY=1 runs just the swap later.
echo "waiting for five quiet minutes..."
quiet=""
for i in $(seq 1 "${QUIET_WAIT_MIN:-120}"); do
  n=$("$(dirname "$0")/as-root.sh" <<'COUNT' | tail -1
pat=$(for m in 0 1 2 3 4 5; do date -d "-$m min" +"%d/%b/%Y:%H:%M"; done | paste -sd'|')
tail -n 20000 /var/log/nginx/access.log | grep -E "\[($pat)" | grep -cE '"(GET|POST) /api/(route|ride|group|plan)' || true
COUNT
)
  if [ "${n:-1}" = 0 ]; then quiet=1; break; fi
  echo "  $n rider requests in the last minutes, waiting ($i)"
  sleep 60
done
[ -n "$quiet" ] || { echo "no quiet moment: upload kept, run again with SWAP_ONLY=1"; exit 2; }
echo "swapping the graphs in..."
"$(dirname "$0")/as-root.sh" <<'REMOTE'
set -e; D=/srv/motonav/routing-data; IN=/home/ops/incoming
# One engine for every country took over from the engines per region. Send
# the data before deploying the app that expects it: the older app works on
# the one engine too, the newer app does not work on the old three.
[ -f /etc/motonav/gh-north.env ] || printf "PORT=8989
HEAP=6g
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
# The old graph, borders, jar and models are moved aside, not deleted, until the new ones answer:
# a graph that does not load or route goes straight back to the old one.
sudo rm -rf $D/prev; sudo mkdir -p $D/prev/routing
sudo systemctl stop motonav-gh@north
for f in graph-north-scored areas graphhopper-web-11.1.jar; do [ -e $D/$f ] && sudo mv $D/$f $D/prev/$f; done
sudo cp -a /srv/motonav/routing/. $D/prev/routing/
sudo mv $IN/routing-data/graph-north-scored $D/graph-north-scored
# the exact borders the graph was built with: the engine refuses the graph without them
sudo mv $IN/routing-data/areas $D/areas
sudo grep -q custom_areas /usr/local/bin/motonav-gh || sudo sed -i "s|-Xms512m|-Xms512m -Ddw.graphhopper.custom_areas.directory=$D/areas|" /usr/local/bin/motonav-gh
sudo mv -f $IN/routing-data/graphhopper-web-11.1.jar $D/
sudo cp -f $IN/routing/* /srv/motonav/routing/
sudo cp -rf $IN/data/. /srv/motonav/data/
sudo rm -rf $IN
# the engine owns its data; its models are root's and readable; the app owns its data
sudo chown -R graphhopper:graphhopper $D
sudo chown -R root:graphhopper /srv/motonav/routing && sudo chmod -R u=rwX,g=rX,o=rX /srv/motonav/routing
sudo chown -R motonav:motonav /srv/motonav/data
sudo systemctl start motonav-gh@north
# Loading a graph takes a few minutes; it counts as good once it plans a short route in Tallinn.
good=""
for i in $(seq 1 120); do
  if curl -s -m 20 -H 'Content-Type: application/json' -d '{"profile":"moto","points":[[24.745,59.437],[24.80,59.42]]}' http://127.0.0.1:8989/route | grep -q '"paths"'; then good=1; break; fi
  sleep 5
done
if [ -z "$good" ]; then
  echo "NEW GRAPH DOES NOT ROUTE: going back to the previous one"
  sudo systemctl stop motonav-gh@north
  for f in graph-north-scored areas graphhopper-web-11.1.jar; do [ -e $D/prev/$f ] && { sudo rm -rf $D/$f; sudo mv $D/prev/$f $D/$f; }; done
  sudo cp -a $D/prev/routing/. /srv/motonav/routing/
  sudo chown -R graphhopper:graphhopper $D
  sudo systemctl start motonav-gh@north
  exit 1
fi
echo "new graph routes"
# The disk holds two graphs only for the swap: the old one goes once the new one answers.
sudo rm -rf $D/prev
du -sh $D /srv/motonav/data
REMOTE
