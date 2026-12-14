#!/bin/bash
# Starts a throwaway Dahba dev network with the explorer on top of it. Everything lives in .dev/ here.
#   scripts/dev-up.sh            then open http://127.0.0.1:8600
#   scripts/dev-down.sh          stops all of it
# DAHBA_BIN = folder with dahbad and stratum-bridge (built with the rkstratum_cpu_miner feature).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="${DAHBA_BIN:-$ROOT/../dahba/target/release}"
DEV="$ROOT/.dev"
mkdir -p "$DEV/node" "$DEV/logs"
cd "$DEV"

for f in "$BIN/dahbad" "$BIN/stratum-bridge" "$ROOT/indexer/target/release/simply-kaspa-indexer" "$ROOT/indexer/target/release/dahba-devtools" "$ROOT/web/dist/index.html"; do
  [ -e "$f" ] || { echo "missing: $f (see README, Build)"; exit 1; }
done
[ -f pids ] && { echo "already running? scripts/dev-down.sh first"; exit 1; }

start() { name="$1"; shift; nohup nice -n 10 "$@" > "logs/$name.log" 2>&1 & echo "$! $name" >> pids; }

start node "$BIN/dahbad" --devnet --utxoindex --enable-unsynced-mining --nodnsseed --disable-upnp --yes --nologfiles \
  --appdir "$DEV/node" --listen=127.0.0.1:36611 --rpclisten=127.0.0.1:36610 --rpclisten-borsh=127.0.0.1:37610 --rpclisten-json=127.0.0.1:38610 --ram-scale=0.3
PG_DIR="$DEV/pg" start db node "$ROOT/scripts/db.mjs" 54329 dahba_devnet
sleep 6

[ -f mining-key ] || "$ROOT/indexer/target/release/dahba-devtools" mining-key devnet > mining-key
cat > bridge.yaml <<YAML
kaspad_address: "127.0.0.1:36610"
block_wait_time: 1000
print_stats: false
log_to_file: false
health_check_port: ""
web_dashboard_port: ""
var_diff: true
shares_per_min: 30
var_diff_stats: false
pow2_clamp: true
extranonce_size: 2
instances:
  - stratum_port: ":35555"
    min_share_diff: 4
    prom_port: ":32114"
    log_to_file: false
YAML
start bridge "$BIN/stratum-bridge" --config bridge.yaml --node-mode external --mine-when-not-synced \
  --internal-cpu-miner --internal-cpu-miner-address "$(cat mining-key)" --internal-cpu-miner-threads 1
sleep 5

DB=postgres://postgres:postgres@127.0.0.1:54329/dahba_devnet
start indexer "$ROOT/indexer/target/release/simply-kaspa-indexer" -s ws://127.0.0.1:37610 -n devnet -d "$DB" -l 127.0.0.1:38500 --log-no-color
NETWORK=devnet NODE_WS=ws://127.0.0.1:38610 DATABASE_URL="$DB" PORT=8600 start api node "$ROOT/server/src/main.js"
sleep 2
echo "explorer: http://127.0.0.1:8600   (logs in .dev/logs, stop with scripts/dev-down.sh)"
