// What the database keeps, and the job that deletes the rest.
//
// A block is in the database for KEEP_BLOCK_DAYS and a mining reward for KEEP_REWARD_DAYS (0 or
// unset: for good). Payments, the blocks that accepted them and their addresses are never deleted.
// Nearly every block holds a reward and nothing else, and the node keeps every block anyway: an
// older block's page is read there (node.js). What is lost is finding an old reward by its own id.
//
// The newest KEEP_NEWEST_BLOCKS blocks (10,000 unless set) and their rewards stay whatever their
// age: a chain nobody mined for days still shows its last blocks.
//
//   node src/prune.js <block days> <reward days>      one run to the end, for a test or by hand
import { pathToFileURL } from 'node:url';
import { pool, setup } from './db.js';

const DAY = 86_400_000;
const positive = (text) => { const n = Number(text); return Number.isFinite(n) && n > 0 ? n : 0; };

const NEWEST = Math.floor(positive(process.env.KEEP_NEWEST_BLOCKS ?? 10_000)); // blocks at the top that are never deleted
const BATCH = 5000;        // rows a statement deletes
const EVERY = 5 * 60_000;  // between runs
const REST = 100;          // between statements, so the indexer's writes are never kept waiting long
const MOST = 400;          // statements a run: a large backlog is worked off over several runs

const rest = () => new Promise((done) => setTimeout(done, REST));

// The four tables rows are deleted from get their space back sooner than PostgreSQL's default
// (a clean-up of dead rows at 5% of the table, not 20%). Set once after a start.
let tuned = false;
async function tune() {
  if (tuned) return;
  for (const table of ['blocks', 'block_parent', 'transactions', 'transactions_acceptances']) {
    await pool.query(`ALTER TABLE ${table} SET (autovacuum_vacuum_scale_factor = 0.05)`);
  }
  tuned = true;
}

/**
 * The first of the newest blocks, which stay: its place in the chain and its time. null while the
 * database has no more blocks than those, and then nothing is deleted at all.
 */
async function newestFrom() {
  const { rows: [b] } = await pool.query(`SELECT blue_score, "timestamp" FROM blocks ORDER BY blue_score DESC OFFSET $1 LIMIT 1`, [NEWEST]);
  return b ? { blueScore: BigInt(b.blue_score), time: Number(b.timestamp) } : null;
}

/**
 * Deletes blocks older than `cutoff` (ms) below the place `below`, oldest first. The table has an
 * index by place in the chain and none by time, so it is walked from its oldest block in steps of
 * BATCH places; a run ends at the first oldest block that is young enough.
 */
async function pruneBlocks(cutoff, below, most) {
  let gone = 0;
  for (let i = 0; i < most; i++) {
    const { rows: [oldest] } = await pool.query(`SELECT blue_score, "timestamp" FROM blocks ORDER BY blue_score LIMIT 1`);
    if (!oldest || Number(oldest.timestamp) >= cutoff || BigInt(oldest.blue_score) >= below) break;
    const r = await pool.query(
      `WITH old AS (SELECT hash FROM blocks
                    WHERE blue_score >= $1::bigint AND blue_score < least($1::bigint + $2, $4::bigint) AND "timestamp" < $3),
            parents AS (DELETE FROM block_parent p USING old WHERE p.block_hash = old.hash)
       DELETE FROM blocks b USING old WHERE b.hash = old.hash`, [oldest.blue_score, BATCH, cutoff, below.toString()]);
    gone += r.rowCount;
    await rest();
  }
  return gone;
}

// Rewards up to this time are gone. Payments of that age stay in the table, and without this mark
// every run would walk past all of them again. Once a day a run starts from zero, for rows of an
// old time that came in late (the indexer catching up after a long stop).
let rewardsGoneTo = 0;
let fullPassAt = 0;

/** Deletes reward transactions older than `cutoff` (ms), and the lines that say which block accepted them */
async function pruneRewards(cutoff, most) {
  if (Date.now() - fullPassAt >= DAY) { rewardsGoneTo = 0; fullPassAt = Date.now(); }
  let gone = 0;
  for (let i = 0; i < most; i++) {
    const { rows: [r] } = await pool.query(
      `WITH old AS (SELECT transaction_id, block_time FROM transactions
                    WHERE subnetwork_id = '\\x01'::bytea AND block_time >= $1 AND block_time < $2
                    ORDER BY block_time LIMIT $3),
            accepted AS (DELETE FROM transactions_acceptances a USING old WHERE a.transaction_id = old.transaction_id),
            rewards AS (DELETE FROM transactions t USING old WHERE t.transaction_id = old.transaction_id)
       SELECT count(*)::int AS n, max(block_time) AS last FROM old`, [rewardsGoneTo, cutoff, BATCH]);
    gone += r.n;
    if (r.n < BATCH) { rewardsGoneTo = cutoff; break; }
    rewardsGoneTo = Number(r.last);
    await rest();
  }
  return gone;
}

let running = false;
/** One run. Returns what it deleted, or null when it did not run (no tables yet, or a run under way). */
export async function prune(blockDays, rewardDays, most = MOST) {
  if (running) return null;
  running = true;
  try {
    if (!(await setup())) return null; // the indexer has not made its tables yet
    if (!blockDays && !rewardDays) return { blocks: 0, rewards: 0 };
    await tune();
    const newest = await newestFrom();
    if (!newest) return { blocks: 0, rewards: 0 };
    const now = Date.now();
    // A whole number (days may be a fraction, the columns are whole milliseconds), and never into the newest blocks
    const before = (keptDays) => Math.min(Math.floor(now - keptDays * DAY), newest.time);
    const blocks = blockDays ? await pruneBlocks(before(blockDays), newest.blueScore, most) : 0;
    const rewards = rewardDays ? await pruneRewards(before(rewardDays), most) : 0;
    return { blocks, rewards };
  } finally {
    running = false;
  }
}

const kept = (n) => (n ? `${n} ${n === 1 ? 'day' : 'days'}` : 'for good');

/** Runs the clean-up on a timer, with what the environment says to keep */
export function startPruning() {
  const blockDays = positive(process.env.KEEP_BLOCK_DAYS);
  const rewardDays = positive(process.env.KEEP_REWARD_DAYS);
  console.log(blockDays || rewardDays
    ? `the database keeps blocks ${kept(blockDays)}, rewards ${kept(rewardDays)}, the newest ${NEWEST} blocks whatever their age, payments for good`
    : 'the database keeps everything');
  const run = async () => {
    try {
      const done = await prune(blockDays, rewardDays);
      if (done && (done.blocks || done.rewards)) console.log(`clean-up: ${done.blocks} blocks and ${done.rewards} rewards deleted`);
    } catch (e) {
      console.log(`clean-up failed: ${e.message || e}`);
    }
  };
  setTimeout(run, 20_000);
  setInterval(run, EVERY);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [blockDays, rewardDays] = process.argv.slice(2).map(positive);
  let total = { blocks: 0, rewards: 0 };
  for (;;) {
    const done = await prune(blockDays, rewardDays);
    if (!done) { console.log('no tables yet'); break; }
    total = { blocks: total.blocks + done.blocks, rewards: total.rewards + done.rewards };
    if (!done.blocks && !done.rewards) break;
  }
  console.log(`deleted ${total.blocks} blocks and ${total.rewards} rewards`);
  process.exit(0);
}
