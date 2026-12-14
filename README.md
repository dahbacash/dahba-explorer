# Dahba Explorer

Block explorer for Dahba (DAH). Runs at https://explorer.dahba.cash.

## Parts

| Folder | What | From |
|---|---|---|
| `indexer/` | Follows a node and writes blocks and transactions to PostgreSQL | [simply-kaspa-indexer](https://github.com/supertypo/simply-kaspa-indexer) at `5e7ffb7`, MIT, patched |
| `server/` | One small Node service: the API, the live feed, and the built web pages | written here |
| `web/` | The pages (Vite + React) | written here |
| `scripts/` | Local test database and the dev network start/stop | written here |

The indexer is the open-source one Kaspa and its forks run. It is built against Dahba's own node
libraries (`../dahba`, path dependencies in `indexer/Cargo.toml`), so it speaks Dahba's network names
and address format. What was changed in it:

- A block reward is paid to a private address that is named once. It gets no address column and no
  address row (`mapping/src/transactions.rs`).
- Only the first 64 bytes of a transaction's payload are stored (same file). A private payment's
  payload is its proof and sealed notes, tens of kilobytes; the pages read its first ten bytes
  (number of actions, what moves into or out of the pool) and the node keeps the rest.
- Kaspa's "mainnet below block 107,107,107 is not synced" check is gone (`kaspad/src/manager.rs`).
  `DAHBA_ALLOW_UNSYNCED=1` lets it read a chain nobody is mining at the moment.
- The version stamp no longer needs a git tag (`cli/src/cli_args.rs`).
- A chain nobody is mining is read to its last block. As it came, the indexer wrote the last
  part batch of blocks only when a next block arrived, waited for the virtual chain to get ahead
  of blocks that had none after them, and stayed ten blocks behind the newest one
  (`indexer/src/blocks/process_blocks.rs`, `transactions/process_transactions.rs`,
  `virtual_chain/fetch_virtual_chain.rs`).
- `devtools/` is a test helper (keys, simnet mining, public sends, and a throwaway wallet that
  pays from public or private funds, mines to itself, and mines two blocks side by side). Test
  networks only.

Kaspa's REST server (Python) and its web explorer were not used: the REST server rests on Kaspa's
Python SDK, which only knows `kaspa:` addresses, and the newer Kaspa explorer has no license.

## What the pages show

- Home: supply against 21 billion, blocks, hashrate, difficulty, reward per block, the last blocks and
  transactions (pushed once a second, no polling from the page).
- Block, transaction and address pages; search by block hash, transaction id or public address.
- A reward's receiver and a private transaction's hidden side read "Private" with the shield.
  No miner is shown anywhere.

## API

Plain numbers, in DAH, for listing sites:

    /api/supply/circulating     /api/supply/total     /api/supply/max

The same under the paths Kaspa's public API uses: `/info/coinsupply/circulating`, `/total`, `/max`,
and `/info/coinsupply` (JSON).

JSON: `/api/summary` (everything on the home page's top),
`/api/blocks`, `/api/block/<hash>`, `/api/txs`, `/api/tx/<id>`, `/api/address/<address>`,
`/api/search?q=`, `/api/live` (server-sent events).

`/api/nodes`: the nodes online now (the public node's machines plus the peers connected to them,
read once a minute; the operator's own machines are counted once, see `OWN_NODES` and `OWN_PING_MS` in
`server/src/config.js`), how many run which version, the public nodes with their place
(`PUBLIC_NODES`), and the count over a day, a week and a month. One figure is written to the
table `node_counts` every five minutes and kept a year. No peer address is handed out. The page
dahba.cash/nodes shows it (`server/src/nodes.js`).

The database keeps payments for good and blocks and mining rewards for a while
(`server/src/prune.js`). A block it no longer has is read from the node and answered in the same
form (`server/src/node.js`). A reward it no longer has is found through its block:
`/api/tx/<id>?block=<block hash>`.

Every transaction carries a `status`: `accepted` (a block of the chain accepted it), `pending`
(too new to tell) or `not_accepted` (the chain went past it). Two blocks found at the same moment:
one ends up beside the chain, and the reward transaction inside it is never accepted; what that
block's miner earns is paid out by the chain block that merges it. The pages strike such an amount
through. The rule is in `statusOf` (`server/src/db.js`).

Supply comes from the node (`getCoinSupply`). Reward per block comes from the schedule in
`server/src/schedule.js`, the same numbers as the node's `coinbase.rs`: if the schedule changes
there, change it here.

## Limits

What keeps one visitor, or many at once, from keeping the server busy (`server/src/limits.js`):

- What reads the database or the node for each request (`/api/blocks`, `/api/block`, `/api/txs`,
  `/api/tx`, `/api/address`, `/api/search`): 60 at once from one internet address, then two a
  second; past that the answer is 429. The figures every page and listing site asks for
  (`/api/summary`, the supply paths, `/api/nodes`) are read once for everybody and are not counted.
- An old block is read at the node, and finding who accepted its reward can take up to 400
  questions to it. Two such searches run at a time and forty wait; past that the answer is 503
  at once. What was found is kept for ten minutes, and everybody who asks for the same block in
  the same moment shares one reading.
- `/api/live`: six open pages from one address, a thousand in all, and pages that open in the
  same second share one reading of the database.

Tests: `node --test server/test/limits.test.js` and
`node --experimental-test-module-mocks --test server/test/load.test.js` (the real server with a
stand-in node and database that count what they are asked).

## Build

    # indexer (Rust 1.92+; uses ../dahba's libraries)
    cd indexer && cargo build --release --ignore-rust-version
    # server and pages
    cd server && pnpm install
    cd web && pnpm install && pnpm build
    cd scripts && pnpm install        # local test database only

## Run a local test network with the explorer

    DAHBA_BIN=/path/to/dahba/target/release scripts/dev-up.sh     # http://127.0.0.1:8600
    scripts/dev-down.sh                                            # stops everything (--wipe deletes the test data)

The node needs `--utxoindex` (balances) and both `--rpclisten-borsh` (indexer) and `--rpclisten-json` (server).

## Server settings (environment)

`NETWORK` (mainnet, testnet, devnet, simnet), `NODE_WS` (the node's JSON wRPC, e.g. `ws://127.0.0.1:28110`),
`DATABASE_URL`, `PORT`, `HOST`, `WEB_DIR`.

`VISITOR_HEADER`: where the server stands behind a proxy, the header in which that proxy names the
address a request came from (the limits by address go by it). Leave it unset where visitors reach
the server directly: the limits then go by the address of the connection. Set it only to a header
the proxy itself writes, since a header a visitor can send would let him pass for anybody.

What the database keeps: `KEEP_BLOCK_DAYS` and `KEEP_REWARD_DAYS` (days, fractions allowed; unset
or 0 keeps them for good) and `KEEP_NEWEST_BLOCKS` (blocks at the top that are never deleted,
10,000 unless set). Payments are always kept. With blocks deleted the node has to keep every
block (`--archival`).

## Running one for a network

- Start the indexer before the chain's first pruning (block 1,080,000), or run it against an archival
  node: it begins at the oldest block its node still has.
- The database grows about 1.7 KB a block (about 1.4 GB a day at ten blocks a second) when it keeps
  everything. The public one keeps payments for good, rewards 30 days and blocks one day.
- Checked on a test network of 552 blocks with nine real payments of every kind,
  three of them after the first clean-up, and two blocks side by side four times: every block,
  every transaction, the address pages and the lists were saved, the clean-up deleted the blocks
  and rewards, and every answer was the same afterwards, read from the node. A reward asked for
  by its own id without its block was the one thing gone. The indexer kept writing through the
  clean-up and after a restart on the cleaned database.
- Checked on a dev network with real payments from `dahba-devtools wallet`:
  private to public, public to public, public to private and private to private all show the
  right sides, amounts and fees.
