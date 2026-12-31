#!/usr/bin/env bash
# Scores every country's map again with the current score_scenery.py (run in
# WSL), without downloading anything: the scored files are scored again in
# place (their old scores are replaced).
#
#   ./rescore_all.sh [country ...]     (default: every *-scored.osm.pbf)
#
# The app's scenery layer and scenic turning points are written to
# ~/moto-nav-data/rescore/, not into app/data: they go in together with the
# new routing graph (install_rescored.sh), so the map and the engine agree.
# After this: merge and build the graph as in south_step.sh (it needs 14 GB
# free on drive D), push, then install_rescored.sh and deploy the app.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DATA="${MOTO_NAV_DATA:-$HOME/moto-nav-data}"
APP="$HERE/../app/data"
PY="${MOTO_NAV_PY:-$HOME/.venvs/motonav/bin/python}"
OUT="$DATA/rescore"
cd "$DATA"
# Room to write: what drive D has free, plus the room inside the WSL disk file that deleted files left (the file never shrinks).
room() { local d=$(( $(df --output=avail -k /mnt/d | tail -1) / 1048576 )) in=$(( ($(stat -c %s /mnt/d/WSL/ext4.vhdx 2>/dev/null || echo 0) / 1024 - $(df --output=used -k / | tail -1)) / 1048576 )); [ "$in" -gt 0 ] || in=0; local gb=$(( d + in )); echo "$(date +%T) room to write: ${gb} GB (drive D ${d}, inside the WSL disk ${in})"; [ "$gb" -ge "$1" ] || { echo "ERROR: drive D below $1 GB, stopped"; exit 1; }; }
[ -s commons-photos.npy ] || echo "WARNING: no commons-photos.npy (fetch_photos.py): iconic counts only Wikidata places"

COUNTRIES=("$@")
[ ${#COUNTRIES[@]} -gt 0 ] || mapfile -t COUNTRIES < <(ls *-scored.osm.pbf | grep -v '^north-' | sed 's/-scored\.osm\.pbf$//')
mkdir -p "$OUT/scenery"
for C in "${COUNTRIES[@]}"; do
  if [ -f "$OUT/$C.done" ]; then echo "$C: already done"; continue; fi
  room 8
  # The country's box, from its layer tiles (0.5 x 0.25 degrees each) with a margin.
  BOX=$("$PY" -I - "$APP/scenery/$C" <<'EOF'
import os, sys
keys = [tuple(int(v) for v in f[:-5].split('_')) for f in os.listdir(sys.argv[1]) if f.endswith('.json')]
xs = [k[0] for k in keys]; ys = [k[1] for k in keys]
print(f'{min(xs) * 0.5 - 0.1},{min(ys) * 0.25 - 0.1},{(max(xs) + 1) * 0.5 + 0.1},{(max(ys) + 1) * 0.25 + 0.1}')
EOF
)
  echo "$(date +%T) == $C ($BOX)"
  "$PY" -I "$HERE/score_scenery.py" "$C-scored.osm.pbf" "$C-rescored.osm.pbf" "$OUT/scenery/$C" "$BOX"
  mv -f "$C-rescored.osm.pbf" "$C-scored.osm.pbf"
  touch "$OUT/$C.done"
done
echo "$(date +%T) DONE: ${COUNTRIES[*]}"
