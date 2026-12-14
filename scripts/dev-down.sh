#!/bin/bash
# Stops everything scripts/dev-up.sh started. `scripts/dev-down.sh --wipe` also deletes the test chain and database.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEV="$ROOT/.dev"
if [ -f "$DEV/pids" ]; then
  tail -r "$DEV/pids" | while read -r pid name; do
    kill "$pid" 2>/dev/null && echo "stopped $name ($pid)"
  done
  sleep 2
  while read -r pid name; do kill -0 "$pid" 2>/dev/null && { kill -9 "$pid"; echo "killed $name ($pid)"; }; done < "$DEV/pids"
  rm -f "$DEV/pids"
fi
pkill -f "$DEV/pg" 2>/dev/null
[ "${1:-}" = "--wipe" ] && rm -rf "$DEV/node" "$DEV/pg" "$DEV/logs" "$DEV/bridge.yaml" && echo "wiped .dev"
exit 0
