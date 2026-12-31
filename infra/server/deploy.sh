#!/usr/bin/env bash
# Deploys the app (run from Git Bash on the PC, or `npm run deploy` in app/).
# Sends the source, builds it on the server in a new release folder, switches
# to it, and goes back to the previous release if the new one does not answer.
set -euo pipefail
HOST="${MOTONAV_HOST:-deploy@145.225.68.39}"
KEY="${MOTONAV_KEY:-$HOME/.ssh/id_ed25519_upcloud}"
APP="$(cd "$(dirname "$0")/../../app" && pwd)"
REL="$(date -u +%Y%m%d-%H%M%S)"
echo "sending source as release $REL..."
tar -C "$APP" --exclude=./node_modules --exclude=./.next --exclude=./user-data --exclude=./data --exclude=./certificates \
  --exclude='./.env*' --exclude=./.hallmark --exclude=./tsconfig.tsbuildinfo -czf - . |
  ssh -i "$KEY" "$HOST" "mkdir -p /srv/motonav/releases/$REL && tar -C /srv/motonav/releases/$REL -xzf - --no-same-owner"
ssh -i "$KEY" "$HOST" REL="$REL" 'bash -s' <<'REMOTE'
set -euo pipefail
# The release belongs to deploy and the app only reads it (split-users.sh), except .next/cache.
umask 022
cd "/srv/motonav/releases/$REL"
echo "installing packages..."
npm ci --no-audit --no-fund 2>&1 | tail -2
echo "building..."
# built on the live box: at low priority and with a capped heap, so the engine and the app keep their share
NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=3072 nice -n 10 npx next build 2>&1 | grep -E "Compiled|rror|Failed" || true
[ -f .next/BUILD_ID ] || { echo "BUILD FAILED: release left in place, nothing switched"; exit 1; }
mkdir -p .next/cache && chmod -R g+w .next/cache
# The data folders are linked in after the build: the bundler refuses links that leave the project.
ln -sfn /srv/motonav/data data
ln -sfn /srv/motonav/user-data user-data
PREV="$(readlink /srv/motonav/current 2>/dev/null || true)"
ln -sfn "/srv/motonav/releases/$REL" /srv/motonav/current
sudo systemctl restart motonav
ok=""
for i in $(seq 1 60); do
  # the health answer touches the database, which runs any new schema steps (lib/db.ts migrate):
  # a release whose steps fail is not left live
  if curl -s -m 5 http://127.0.0.1:3300/api/health 2>/dev/null | grep -q '"database":true'; then ok=1; break; fi
  sleep 1
done
if [ -z "$ok" ]; then
  echo "NEW RELEASE DOES NOT ANSWER"
  sudo journalctl -u motonav -n 20 --no-pager
  if [ -n "$PREV" ]; then ln -sfn "$PREV" /srv/motonav/current && sudo systemctl restart motonav && echo "went back to $PREV"; fi
  exit 1
fi
echo "release $REL is live"
# keep the five newest releases
sudo /usr/local/sbin/motonav-prune-releases  # root: the app writes cache files there as its own user
REMOTE
