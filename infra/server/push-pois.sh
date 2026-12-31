#!/usr/bin/env bash
# Sends only the place files (app/data/pois-*.json: fuel, sights, cafes...) to the
# server, for the countries already there. The app re-reads them when they change:
# no restart, and the routing engine is not touched (push-data.sh does the whole map).
set -euo pipefail
HOST="${MOTONAV_OPS:-ops@145.225.68.39}"
KEY="${MOTONAV_KEY:-$HOME/.ssh/id_ed25519_upcloud}"
HERE="$(cd "$(dirname "$0")/../.." && pwd)"
LIVE="$(ssh -i "$KEY" "$HOST" 'ls /srv/motonav/data/ | grep -E "^pois-.*\.json$"')"
[ -n "$LIVE" ] || { echo "no place files on the server"; exit 1; }
echo "sending: $(echo $LIVE | wc -w) files"
(cd "$HERE/app/data" && tar -cf - $LIVE) | ssh -i "$KEY" "$HOST" 'rm -rf ~/incoming-pois && mkdir -p ~/incoming-pois && tar -C ~/incoming-pois -xf - --no-same-owner'
"$(dirname "$0")/as-root.sh" <<'REMOTE'
set -e
for f in /home/ops/incoming-pois/pois-*.json; do
  # a file that is not valid JSON stays out
  python3 -c "import json,sys; json.load(open(sys.argv[1]))" "$f" || { echo "skipped (broken): $f"; continue; }
  install -o motonav -g motonav -m 644 "$f" "/srv/motonav/data/$(basename "$f").new"
  mv -f "/srv/motonav/data/$(basename "$f").new" "/srv/motonav/data/$(basename "$f")"
done
rm -rf /home/ops/incoming-pois
echo "place files in place: $(ls /srv/motonav/data/pois-*.json | wc -l)"
REMOTE
