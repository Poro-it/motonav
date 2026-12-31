#!/usr/bin/env bash
# Puts the scenery layer and scenic turning points made by rescore_all.sh into
# app/data (run in WSL), once the routing graph built from the same scores is
# live. Then deploy the app.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DATA="${MOTO_NAV_DATA:-$HOME/moto-nav-data}"
APP="$HERE/../app/data"
OUT="$DATA/rescore"
for done in "$OUT"/*.done; do
  C="$(basename "$done" .done)"
  [ -d "$OUT/scenery/$C" ] || { echo "$C: no layer, skipped"; continue; }
  rm -rf "$APP/scenery/$C"
  cp -r "$OUT/scenery/$C" "$APP/scenery/$C"
  cp "$OUT/scenic-roads-$C.json" "$APP/scenic-roads-$C.json"
  echo "$C: installed"
done
