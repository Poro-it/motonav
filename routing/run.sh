#!/usr/bin/env bash
# Runs GraphHopper in WSL. Data (jar, map, graph cache) lives on the WSL disk
# for speed; config and models are read from this folder.
#
#   ./run.sh [map.osm.pbf] [heap] [port] [RAM_STORE|MMAP]
#   ./run.sh estonia-scored.osm.pbf 3g
#   ./run.sh finland-scored.osm.pbf 2g 8991 MMAP
#
# MMAP keeps the graph on disk instead of in memory: slower routes, but a
# large region runs on a machine with little free RAM.
# The map must first go through tag_road_numbers.py, then score_scenery.py.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DATA="${MOTO_NAV_DATA:-$HOME/moto-nav-data}"
MAP="${1:-estonia-scored.osm.pbf}"
HEAP="${2:-3g}"
PORT="${3:-8989}"
STORE="${4:-RAM_STORE}"
REGION="$(basename "$MAP" .osm.pbf)"

# One config per region, differing only in port and storage.
CONFIG="$DATA/config-$REGION.yml"
sed -e "s/port: 8989/port: $PORT/" -e "s/port: 8990/port: $((PORT + 1))/" \
    -e "s/default_type: RAM_STORE/default_type: $STORE/" "$HERE/config.yml" > "$CONFIG"

# Exact borders (export_borders.py), read when a map is imported: without
# them roads along a border can land in the wrong country.
AREAS=()
[ -d "$DATA/areas" ] && AREAS=(-Ddw.graphhopper.custom_areas.directory="$DATA/areas")
# The engine's own region map splits Turkey from Europe for the landmarks: no route crossed the
# Turkish border (2026-12-22). An empty map there means one region. One profile at a time: two
# landmark files plus the graph do not fit the page cache (2026-12-29, disk-bound at 80 MB/s).
# (in the config itself: the engine ignores these keys as -D options when config.yml lacks them)
if [ -f "$DATA/no-split.geo.json" ]; then
  sed -i "s|^  prepare.min_network_size:|  prepare.lm.split_area_location: $DATA/no-split.geo.json\n  prepare.lm.threads: 1\n&|" "$CONFIG"
fi

cd "$DATA"
exec java -Xmx"$HEAP" -Xms1g "${AREAS[@]}" \
  -Ddw.graphhopper.datareader.file="$DATA/$MAP" \
  -Ddw.graphhopper.graph.location="$DATA/graph-$REGION" \
  -Ddw.graphhopper.custom_models.directory="$HERE" \
  -jar "$DATA/graphhopper-web-11.1.jar" server "$CONFIG"
