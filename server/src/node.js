// Blocks read from the node itself. The database keeps the newest blocks only (see prune.js); the
// node keeps every block, so an older one is asked for there and handed out in the same form.
import { call } from './rpc.js';
import { ADDRESS_WORD } from './config.js';
import * as db from './db.js';
import { kept, gate } from './limits.js';

// Reading an old block at the node is the slow kind of work here: finding who accepted its reward
// can take up to 400 questions to the node. So that one page asked for over and over, or many
// old pages asked for at once, cannot keep the node busy:
// - who accepted a block's reward is kept for ten minutes once found (a block that has none yet,
//   the newest, is asked again);
// - two such searches run at a time and forty wait; past that the answer is "busy" at once;
// - a block or a transaction read at the node is kept for five seconds, and everybody who asks
//   for it in the same moment shares one reading.
const acceptedOnce = kept({ most: 20000, forMs: 600_000, keep: (by) => by !== null });
const searching = gate({ atOnce: 2, waiting: 40 });
const blockOnce = kept({ most: 500, forMs: 5000, keep: (b) => b !== null });
const txOnce = kept({ most: 500, forMs: 5000, keep: (t) => t !== null });

const START = ADDRESS_WORD + '1';
const isReward = (t) => /^01(00)*$/.test(t.subnetworkId || '');

/** A block as the node gives it, or null when the node does not have it. Throws when the node is away. */
async function getBlock(hash, includeTransactions) {
  try {
    return (await call('getBlock', { hash, includeTransactions })).block;
  } catch (e) {
    if (e.answered) return null;
    throw e;
  }
}

export async function hasBlock(hash) {
  return !!(await getBlock(hash, false));
}

/**
 * A transaction as the node gives it → a row like the database's, for `db.shapeTx`.
 * `waiting`: nothing can be said yet about whether it is accepted (the row then reads pending).
 */
function row(t, acceptedBy, waiting) {
  const v = t.verboseData || {};
  return {
    id: v.transactionId,
    hash: v.hash,
    subnetwork: t.subnetworkId,
    mass: v.computeMass ? Number(v.computeMass) : null,
    block_time: v.blockTime,
    version: t.version,
    block: v.blockHash,
    payload_head: (t.payload || '').slice(0, 84),
    // The node does not say what an input spent: its amount and address stay unknown here
    inputs: (t.inputs || []).map((i) => ({ amount: null, script: null, tx: i.previousOutpoint.transactionId, index: i.previousOutpoint.index })),
    outputs: (t.outputs || []).map((o) => {
      const address = o.verboseData?.scriptPublicKeyAddress;
      return {
        amount: String(o.value),
        script: (o.scriptPublicKey || '').slice(4), // the first two bytes are the script's version
        address: address?.startsWith(START) ? address.slice(START.length) : null,
      };
    }),
    accepted_by: acceptedBy,
    waiting,
  };
}

/**
 * The block that accepted this block's reward: the next block of the chain after it. A block
 * that is not on the chain has none (its reward transaction is never accepted).
 */
function rewardAcceptedBy(verbose) {
  if (!verbose.isChainBlock) return Promise.resolve(null);
  return acceptedOnce(verbose.hash, () => searching(() => acceptedBySearch(verbose)));
}

async function acceptedBySearch(verbose) {
  // Every block found while this one was a tip names it as a parent: all are looked at, a few at a time
  const children = (verbose.childrenHashes || []).slice(0, 400);
  for (let i = 0; i < children.length; i += 8) {
    const some = children.slice(i, i + 8);
    const blocks = await Promise.all(some.map((child) => getBlock(child, false)));
    const n = blocks.findIndex((c) => c?.verboseData?.isChainBlock && c.verboseData.selectedParentHash === verbose.hash);
    if (n >= 0) return some[n];
  }
  return null;
}

/**
 * A transaction of a block the node gave, as the API hands it out. Whether it is accepted:
 * - a reward: by the next block of the chain, when its own block is on the chain. On the chain
 *   with no next block yet = the newest block, the reward still waits. Beside the chain it is
 *   never accepted, which `db.shapeTx` says once the chain has gone past the block.
 * - a payment the database does not have: unknown here, so it reads as waiting.
 */
async function shape(t, verbose, at, reward) {
  if (!isReward(t)) return db.shapeTx(row(t, null, true), at);
  const by = await reward();
  return db.shapeTx(row(t, by, !by && !!verbose.isChainBlock), at);
}

/**
 * The transactions of a block the node gave: from the database where it has them, else from the node's own copy.
 * `at`: the chain mark (`db.chainMark`), read before the block was asked for.
 */
async function transactions(block, at) {
  const verbose = block.verboseData;
  const ids = verbose.transactionIds || [];
  const known = await db.txs(ids);
  const own = new Map((block.transactions || []).map((t) => [t.verboseData?.transactionId, t]));
  const list = [];
  let acceptedBy; // asked once, and only when a reward has to be built from the node's copy
  const reward = () => (acceptedBy ??= rewardAcceptedBy(verbose));
  for (const id of ids) {
    if (known.has(id)) { list.push(known.get(id)); continue; }
    const t = own.get(id);
    if (t) list.push(await shape(t, verbose, at, reward));
  }
  return { list, count: ids.length };
}

/** A block page's data, read from the node. null when the node does not have the block. */
export function block(hash) {
  return blockOnce(hash, () => readBlock(hash));
}

async function readBlock(hash) {
  const at = await db.chainMark();
  const b = await getBlock(hash, true);
  if (!b) return null;
  const h = b.header, v = b.verboseData;
  const { list, count } = await transactions(b, at);
  return {
    hash: v.hash, blueScore: Number(h.blueScore), daaScore: Number(h.daaScore), time: Number(h.timestamp), bits: Number(h.bits),
    version: h.version, selectedParent: v.selectedParentHash ?? null,
    parents: h.parentsByLevel?.[0] ?? [], children: (v.childrenHashes || []).slice(0, 20),
    merged: (v.mergeSetBluesHashes?.length || 0) + (v.mergeSetRedsHashes?.length || 0), chain: !!v.isChainBlock,
    transactions: list, txCount: count,
  };
}

/** One transaction of a block the node has, for a transaction the database no longer keeps (an old reward) */
export function tx(blockHash, id) {
  return txOnce(`${blockHash} ${id}`, () => readTx(blockHash, id));
}

async function readTx(blockHash, id) {
  const at = await db.chainMark();
  const b = await getBlock(blockHash, true);
  const t = b?.transactions?.find((x) => x.verboseData?.transactionId === id);
  return t ? shape(t, b.verboseData, at, () => rewardAcceptedBy(b.verboseData)) : null;
}
