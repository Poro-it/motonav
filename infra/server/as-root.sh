#!/usr/bin/env bash
# Runs a script as root on the MotoNav server, through the ops account
# (split-users.sh). ops' sudo asks for a password; it comes from KeePass on
# the PC and goes down the same SSH session as the script, never into a file,
# an argument or the terminal:
#
#   infra/server/as-root.sh < some-script.sh
#   infra/server/as-root.sh <<'EOF' ... EOF
#
# MOTONAV_SUDO_PW_CMD: a command that prints the password of KeePass entry
# "motonav server ops sudo" (kept outside this public repo).
set -euo pipefail
HOST="${MOTONAV_OPS:-ops@145.225.68.39}"
KEY="${MOTONAV_KEY:-$HOME/.ssh/id_ed25519_upcloud}"
PW_CMD="${MOTONAV_SUDO_PW_CMD:-$HOME/.motonav/ops-sudo-pw}"
[ -x "$PW_CMD" ] || [ -n "${MOTONAV_SUDO_PW_CMD:-}" ] || { echo "no password helper at $PW_CMD (see the vault note)" >&2; exit 1; }
# </dev/null: wsl.exe would otherwise eat the script. pipefail: no password, no run.
{ "$PW_CMD" </dev/null; cat; } | ssh -i "$KEY" "$HOST" 'sudo -S -p "" bash -s'
