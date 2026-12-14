import pg from 'pg';
import { DATABASE_URL } from './config.js';
import { addressOfScript, fullAddress } from './address.js';

pg.types.setTypeParser(20, (v) => v); // BIGINT stays text: amounts go beyond exact JS numbers
export const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 8 });
const q = async (text, params) => (await pool.query(text, params)).rows;

// The indexer stores a subnetwork id without its trailing zero bytes: '' regular, '01' block reward, '03' private
const subnet = (hexText) => (hexText || '').replace(/(00)+$/, '');
const COINBASE = '01';
const SHIELDED = '03';

const TX_COLUMNS = `
  encode(t.transaction_id,'hex') AS id, encode(t.hash,'hex') AS hash, encode(t.subnetwork_id,'hex') AS subnetwork,
  t.mass, t.block_time, t.version, encode(t.block_hash,'hex') AS block,
  encode(substring(t.payload from 1 for 42),'hex') AS payload_head,
  (SELECT json_agg(json_build_object(
      'amount', i.previous_outpoint_amount::text,
      'script', encode(i.previous_outpoint_script,'hex'),
      'tx', encode(i.previous_outpoint_hash,'hex'),
      'index', i.previous_outpoint_index) ORDER BY i.index) FROM unnest(t.inputs) i) AS inputs,
  (SELECT json_agg(json_build_object(
      'amount', o.amount::text,
      'script', encode(o.script_public_key,'hex'),
      'address', o.script_public_key_address) ORDER BY o.index) FROM unnest(t.outputs) o) AS outputs,
  encode(a.block_hash,'hex') AS accepted_by`;
const TX_FROM = `FROM transactions t LEFT JOIN transactions_acceptances a ON a.transaction_id = t.transaction_id`;

function int64le(hexText) {
  const v = BigInt.asIntN(64, BigInt('0x' + hexText.match(/../g).reverse().join('')));
  return v;
}

/**
 * How far the indexer has followed the chain: the chain block before the newest one whose
 * accepted transactions are written. The indexer saves that newest block's hash after every
 * batch (`vcp_checkpoint`), so whatever a chain block up to the mark's block had to accept is in
 * the database. Read before the rows it is compared with, never after.
 *
 * The saved block's own row is of no use here: blocks are written in batches of their own, and on
 * a busy chain the saved block is nearly always one the `blocks` table does not have yet (seen on
 * the real chain, six reads of six). What it accepted is always there, written before its hash
 * was saved: among it the reward of the chain block before it, whose payload begins with that
 * block's place in the chain (blue score, 8 bytes) and whose time is that block's time.
 */
let mark = { at: 0, value: null };
export async function chainMark() {
  if (Date.now() - mark.at < 1000) return mark.value;
  const [p] = await q(
    `SELECT t.block_time, encode(substring(t.payload from 1 for 8),'hex') AS score
     FROM vars v
     JOIN transactions_acceptances a ON a.block_hash = decode(v.value,'hex')
     JOIN transactions t ON t.transaction_id = a.transaction_id
     WHERE v.key = 'vcp_checkpoint' AND t.subnetwork_id = '\\x${COINBASE}'::bytea LIMIT 1`);
  const found = p?.score?.length === 16 && p.block_time != null;
  mark = { at: Date.now(), value: found ? { blueScore: int64le(p.score), time: Number(p.block_time) } : null };
  return mark.value;
}

// A payment waits this long (in the chain's own time, ms) for a block of the chain to accept it
const PAYMENT_WAIT = 60_000;

/**
 * Where a transaction stands: `accepted` by a block of the chain, `pending` (too new to tell), or
 * `not_accepted` (the chain went past it).
 * - A block's reward is accepted by the next block of the chain after it, and only if its own
 *   block is on the chain. When two blocks are found at the same moment one of them ends up
 *   beside the chain, and the reward transaction inside it is never accepted (what that block's
 *   miner earns is paid out by the chain block that merges it, in its own reward). The reward's
 *   payload begins with its block's place in the chain (blue score, 8 bytes), so this is exact:
 *   every chain block up to the mark has had its reward accepted, so an unaccepted reward of a
 *   block no further on than the mark belongs to a block beside the chain and stays unaccepted.
 * - A payment is accepted by the chain block that merges its block, a moment later. One that is
 *   still not accepted a minute of chain time on was refused (spent twice) or its block left out.
 * `r.waiting`: the row came from the node and nothing can be said yet (see node.js).
 */
function statusOf(r, kind, at) {
  if (r.accepted_by) return 'accepted';
  if (r.waiting || !at) return 'pending';
  if (kind === 'reward') {
    const head = r.payload_head || '';
    return head.length >= 16 && int64le(head.slice(0, 16)) <= at.blueScore ? 'not_accepted' : 'pending';
  }
  return r.block_time != null && at.time - Number(r.block_time) > PAYMENT_WAIT ? 'not_accepted' : 'pending';
}

/**
 * One row of the transactions table as the API hands it out. `node.js` builds the same row from a
 * block the node gave, so both ways of reading a transaction end in this one function.
 * `at`: the chain mark (`chainMark`), read before the row was.
 */
export function shapeTx(r, at) {
  const sub = subnet(r.subnetwork);
  const kind = sub === COINBASE ? 'reward' : sub === SHIELDED ? 'private' : 'public';
  const inputs = (r.inputs || []).map((i) => ({
    address: addressOfScript(i.script),
    amount: i.amount, // null until the indexer has seen the spent output
    tx: i.tx,
    index: i.index,
  }));
  const outputs = (r.outputs || []).map((o) => {
    // A reward is paid to a private address named once (its text starts with z); the explorer shows no address for it
    const address = o.address && !o.address.startsWith('z') ? fullAddress(o.address) : addressOfScript(o.script);
    return { address, private: !address, amount: o.amount };
  });
  let shielded = null;
  if (kind === 'private' && r.payload_head && r.payload_head.length >= 20) {
    // header: action count (1) | flags (1) | value balance (8, signed LE): what leaves the pool, net
    shielded = { actions: parseInt(r.payload_head.slice(0, 2), 16), valueBalance: int64le(r.payload_head.slice(4, 20)).toString() };
  }
  const sum = (list) => list.reduce((s, x) => (x.amount == null ? s : s + BigInt(x.amount)), 0n);
  const inSum = sum(inputs), outSum = sum(outputs);
  const known = inputs.every((i) => i.amount != null);
  let fee = null;
  if (kind !== 'reward' && known) {
    const f = inSum + (shielded ? BigInt(shielded.valueBalance) : 0n) - outSum;
    if (f >= 0n) fee = f.toString();
  }
  // What a list shows as the amount: what moved to someone else, without the change that comes back
  const senders = new Set(inputs.map((i) => i.address).filter(Boolean));
  const away = sum(outputs.filter((o) => !o.address || !senders.has(o.address)));
  const vb = shielded ? BigInt(shielded.valueBalance) : 0n;
  let amount = null;
  if (kind === 'reward') amount = outSum;
  else if (kind === 'public') amount = away > 0n ? away : outSum;
  else if (vb > 0n) amount = away > 0n ? away : null; // out of the private pool; with no public output only the fee left it
  else if (vb < 0n) amount = -vb; // into the private pool
  return {
    id: r.id, hash: r.hash, kind, amount: amount == null ? null : amount.toString(), time: r.block_time == null ? null : Number(r.block_time), mass: r.mass, version: r.version ?? 0, // the indexer leaves a version of 0 empty
    block: r.block, acceptedBy: r.accepted_by, accepted: !!r.accepted_by, status: statusOf(r, kind, at),
    inputs, outputs, shielded, fee,
    publicIn: inSum.toString(), publicOut: outSum.toString(),
  };
}

export async function latestBlocks(limit, before) {
  return (await q(
    `SELECT encode(hash,'hex') AS hash, blue_score, daa_score, "timestamp", COALESCE(cardinality(transaction_ids),0) AS txs
     FROM blocks ${before ? 'WHERE blue_score < $2' : ''} ORDER BY blue_score DESC, "timestamp" DESC LIMIT $1`,
    before ? [limit, before] : [limit],
  )).map((b) => ({ hash: b.hash, blueScore: Number(b.blue_score), daaScore: Number(b.daa_score), time: Number(b.timestamp), txs: b.txs }));
}

export async function block(hash) {
  const at = await chainMark();
  const [b] = await q(
    `SELECT encode(hash,'hex') AS hash, blue_score, daa_score, "timestamp", bits, version,
            encode(selected_parent_hash,'hex') AS selected_parent,
            (SELECT array_agg(encode(x,'hex')) FROM unnest(transaction_ids) x) AS tx_ids,
            COALESCE(cardinality(merge_set_blues_hashes),0) AS blues, COALESCE(cardinality(merge_set_reds_hashes),0) AS reds,
            -- on the chain: it accepted something, or its own reward (its first transaction) was accepted
            (EXISTS (SELECT 1 FROM transactions_acceptances a WHERE a.block_hash = blocks.hash)
             OR EXISTS (SELECT 1 FROM transactions_acceptances a WHERE a.transaction_id = blocks.transaction_ids[1])) AS chain
     FROM blocks WHERE hash = decode($1,'hex')`, [hash]);
  if (!b) return null;
  const parents = (await q(`SELECT encode(parent_hash,'hex') AS h FROM block_parent WHERE block_hash = decode($1,'hex')`, [hash])).map((r) => r.h);
  const children = (await q(`SELECT encode(block_hash,'hex') AS h FROM block_parent WHERE parent_hash = decode($1,'hex') LIMIT 20`, [hash])).map((r) => r.h);
  const ids = b.tx_ids || [];
  const rows = ids.length ? await q(`SELECT ${TX_COLUMNS} ${TX_FROM} WHERE t.transaction_id = ANY($1::bytea[])`, [ids.map((i) => Buffer.from(i, 'hex'))]) : [];
  const byId = new Map(rows.map((r) => [r.id, shapeTx(r, at)]));
  return {
    hash: b.hash, blueScore: Number(b.blue_score), daaScore: Number(b.daa_score), time: Number(b.timestamp), bits: Number(b.bits),
    version: b.version, selectedParent: b.selected_parent, parents, children, merged: b.blues + b.reds, chain: b.chain,
    transactions: ids.map((i) => byId.get(i)).filter(Boolean), txCount: ids.length,
  };
}

export async function tx(id) {
  const at = await chainMark();
  const [r] = await q(`SELECT ${TX_COLUMNS} ${TX_FROM} WHERE t.transaction_id = decode($1,'hex')`, [id]);
  return r ? shapeTx(r, at) : null;
}

/** The transactions with these ids that the database has, by id */
export async function txs(ids) {
  if (!ids.length) return new Map();
  const at = await chainMark();
  const rows = await q(`SELECT ${TX_COLUMNS} ${TX_FROM} WHERE t.transaction_id = ANY($1::bytea[])`, [ids.map((i) => Buffer.from(i, 'hex'))]);
  return new Map(rows.map((r) => [r.id, shapeTx(r, at)]));
}

// Rewards are nearly every row of the table: a block has one, and few blocks have a payment. The
// newest payments are read through an index of their own (`setup`), whose condition this repeats
// word for word. Without it the list of payments would read the whole table to find ten.
const NOT_A_REWARD = `subnetwork_id IS DISTINCT FROM '\\x${COINBASE}'::bytea`;

export async function latestTxs(limit, includeRewards) {
  const at = await chainMark();
  const rows = await q(
    `SELECT ${TX_COLUMNS} ${TX_FROM}
     ${includeRewards ? '' : `WHERE t.${NOT_A_REWARD}`}
     ORDER BY t.block_time DESC LIMIT $1`, [limit]);
  return rows.map((r) => shapeTx(r, at));
}

/**
 * What this server adds to the indexer's tables: the index of payments. Asked for at start and
 * before every clean-up, since the indexer makes its tables itself and may not have yet.
 */
export async function setup() {
  const [have] = await q(
    `SELECT to_regclass('public.transactions') AS t,
            (SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass('public.transactions_payments')) AS usable`);
  if (!have.t) return false;
  if (have.usable) return true;
  // CONCURRENTLY: the indexer keeps writing while the index is built. A build that was cut short
  // (the server stopped in the middle) leaves an index nothing can use; that one is made again.
  if (have.usable === false) await pool.query(`DROP INDEX CONCURRENTLY IF EXISTS transactions_payments`);
  await pool.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS transactions_payments ON transactions (block_time DESC) WHERE ${NOT_A_REWARD}`);
  return true;
}

export async function addressTxs(body, limit, before) {
  const at = await chainMark();
  const picks = await q(
    `SELECT transaction_id, block_time FROM addresses_transactions
     WHERE address = $1 ${before ? 'AND block_time < $3' : ''} ORDER BY block_time DESC LIMIT $2`,
    before ? [body, limit, before] : [body, limit]);
  if (!picks.length) return [];
  const rows = await q(`SELECT ${TX_COLUMNS} ${TX_FROM} WHERE t.transaction_id = ANY($1::bytea[])`, [picks.map((p) => p.transaction_id)]);
  return rows.map((r) => shapeTx(r, at)).sort((x, y) => (y.time ?? 0) - (x.time ?? 0));
}

export async function addressTxCount(body) {
  const [r] = await q(`SELECT count(*)::int AS n FROM (SELECT 1 FROM addresses_transactions WHERE address = $1 LIMIT 10000) s`, [body]);
  return r.n;
}

export async function has(table, column, hexText) {
  const [r] = await q(`SELECT 1 AS x FROM ${table} WHERE ${column} = decode($1,'hex') LIMIT 1`, [hexText]);
  return !!r;
}

export async function indexedTip() {
  // The newest block by its place in the chain (an index answers this; the largest time of all blocks would read every row)
  const [r] = await q(`SELECT blue_score, "timestamp" FROM blocks ORDER BY blue_score DESC LIMIT 1`);
  return r?.blue_score == null ? null : { blueScore: Number(r.blue_score), time: Number(r.timestamp) };
}
