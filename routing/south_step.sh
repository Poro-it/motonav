#!/usr/bin/env bash
# Adds countries to the one map (run in WSL):  ./south_step.sh poland germany
# Downloads each, takes it through prepare_country.sh, and merges all scored
# countries into north-scored.new.osm.pbf. Stops when drive D (where the WSL
# disk file lives) runs short: df inside WSL does not show that.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DATA="${MOTO_NAV_DATA:-$HOME/moto-nav-data}"
cd "$DATA"
# Room to write: what drive D has free, plus the room inside the WSL disk file that deleted files left (the file never shrinks).
room() { local d=$(( $(df --output=avail -k /mnt/d | tail -1) / 1048576 )) in=$(( ($(stat -c %s /mnt/d/WSL/ext4.vhdx 2>/dev/null || echo 0) / 1024 - $(df --output=used -k / | tail -1)) / 1048576 )); [ "$in" -gt 0 ] || in=0; local gb=$(( d + in )); echo "$(date +%T) room to write: ${gb} GB (drive D ${d}, inside the WSL disk ${in})"; [ "$gb" -ge "$1" ] || { echo "ERROR: drive D below $1 GB, stopped"; exit 1; }; }
for C in "$@"; do
  room 12
  if [ ! -s "$C-scored.osm.pbf" ]; then
    [ -s "$C.osm.pbf" ] || { echo "$(date +%T) downloading $C"; wget -q -c "https://download.geofabrik.de/europe/$C-latest.osm.pbf" -O "$C.osm.pbf.part" && mv "$C.osm.pbf.part" "$C.osm.pbf"; }
    echo "$(date +%T) $C: $(du -h "$C.osm.pbf" | cut -f1)"
    room 10
    "$HERE/prepare_country.sh" "$C"
  fi
done
room 14
echo "$(date +%T) merging"
# every country scored so far goes in, the new ones with the old
osmium merge $(ls *-scored.osm.pbf | grep -v '^north-') -o north-scored.new.osm.pbf --overwrite
# Countries downloaded on different days can hold two versions of one border
# node or road, and the engine refuses a map with the same id twice. Read as
# a history file, only the newest version of each is kept.
osmium time-filter -F osh.pbf north-scored.new.osm.pbf -o north-scored.dedup.osm.pbf --overwrite
mv -f north-scored.dedup.osm.pbf north-scored.new.osm.pbf
echo "$(date +%T) merged: $(du -h north-scored.new.osm.pbf | cut -f1)"
room 8
echo DONE
