#!/usr/bin/env bash
# Takes one country's map download through the whole chain (run in WSL):
# road-number codes, scenery scores, and the app's data files.
#
#   ./prepare_country.sh latvia
#
# Reads  ~/moto-nav-data/<country>.osm.pbf  (from download.geofabrik.de)
# Writes ~/moto-nav-data/<country>-scored.osm.pbf  (ready for merge_region.sh)
#        app/data/{good-roads,pois,places}-<country>.json, app/data/scenery/<country>/
set -euo pipefail
C="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
DATA="${MOTO_NAV_DATA:-$HOME/moto-nav-data}"
APP="$HERE/../app/data"
PY="${MOTO_NAV_PY:-$HOME/.venvs/motonav/bin/python}"

echo "== $C: road numbers"
"$PY" "$HERE/tag_road_numbers.py" "$DATA/$C.osm.pbf" "$DATA/$C-moto.osm.pbf"
echo "== $C: scenery"
"$PY" "$HERE/score_scenery.py" "$DATA/$C-moto.osm.pbf" "$DATA/$C-scored.osm.pbf" "$APP/scenery/$C" "$DATA/$C.osm.pbf"
rm -f "$DATA/$C-moto.osm.pbf"
echo "== $C: app data"
"$PY" "$HERE/export_good_roads.py" "$DATA/$C.osm.pbf" "$APP/good-roads-$C.json"
"$PY" "$HERE/export_pois.py" "$DATA/$C.osm.pbf" "$APP/pois-$C.json"
"$PY" "$HERE/export_places.py" "$DATA/$C.osm.pbf" "$APP/places-$C.json"
echo "== $C: done"
