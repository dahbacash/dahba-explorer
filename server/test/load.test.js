// What one visitor, or many at once, can make the server do: the real server (src/main.js) on a
// port of its own, with a stand-in for the node and for the database that count what they are asked.
//
//   node --experimental-test-module-mocks --test server/test/load.test.js
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const PORT = 8691;
process.env.PORT = String(PORT);
process.env.VISITOR_HEADER = 'x-visitor';
const asked = { getBlock: 0, latestBlocks: 0 };
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const hex = (n) => n.toString(16).padStart(64, '0');
const REWARD = '01' + '00'.repeat(19);

// An old block of the chain with 400 children, of which the last is the one that accepted its reward
const blockOf = (hash, whole) => {
  const n = BigInt('0x' + hash);
  const child = n >= 1n << 200n;
  const parent = child ? hex(n >> 200n) : null;
  return {
    header: { blueScore: '5', daaScore: '5', timestamp: '1', bits: 1, version: 1, parentsByLevel: [[]] },
    verboseData: {
      hash,
      isChainBlock: child ? (n & 0xffffn) === 399n : true,
      selectedParentHash: parent,
      childrenHashes: child ? [] : Array.from({ length: 400 }, (_, i) => hex((n << 200n) + BigInt(i))),
      transactionIds: [hex(n + 7n)],
    },
    transactions: whole ? [{ subnetworkId: REWARD, version: 0, inputs: [], outputs: [], payload: '', verboseData: { transactionId: hex(n + 7n), hash: hex(n + 7n), blockHash: hash, blockTime: '1' } }] : [],
  };
};

mock.module('../src/rpc.js', {
  exports: {
    call: async (method, params) => {
      if (method === 'getBlock') {
        asked.getBlock += 1;
        await pause(1);
        return { block: blockOf(params.hash, params.includeTransactions) };
      }
      if (method === 'getBlockDagInfo') return { virtualDaaScore: '7000000', difficulty: 1, pastMedianTime: '1' };
      if (method === 'getCoinSupply') return { circulatingSompi: '400000000000000000' };
      if (method === 'getInfo') return { mempoolSize: '0' };
      if (method === 'getServerInfo') return { isSynced: true, serverVersion: '1' };
      return {};
    },
    callAt: async () => ({}),
    parse: JSON.parse,
  },
});
mock.module('../src/db.js', {
  exports: {
    pool: {},
    chainMark: async () => ({}),
    shapeTx: (row) => row,
    latestBlocks: async () => { asked.latestBlocks += 1; await pause(5); return []; },
    latestTxs: async () => [],
    block: async () => null,
    tx: async () => null,
    txs: async () => new Map(),
    setup: async () => {},
    addressTxs: async () => [],
    addressTxCount: async () => 0,
    has: async () => false,
    indexedTip: async () => null,
  },
});
mock.module('../src/prune.js', { exports: { startPruning: () => {}, prune: async () => {} } });
mock.module('../src/nodes.js', { exports: { nodes: async () => ({}), startCounting: () => {}, versionOf: () => '', tally: () => ({}) } });

await import('../src/main.js');
await pause(200);
const at = `http://127.0.0.1:${PORT}`;
const get = (path, ip) => fetch(at + path, { headers: { 'x-visitor': ip } });

test('an old block asked for by many at once is searched for once, and not again after', async () => {
  const hash = hex(1n);
  const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => get(`/api/block/${hash}`, `10.0.0.${i}`)));
  assert.ok(answers.every((answer) => answer.status === 200), answers.map((answer) => answer.status).join(' '));
  const block = await answers[0].json();
  assert.equal(block.transactions[0].accepted_by, hex((1n << 200n) + 399n), 'the reward names the block that accepted it');
  assert.ok(asked.getBlock <= 402, `${asked.getBlock} questions to the node for thirty visitors`);
  const before = asked.getBlock;
  await pause(5100); // the page itself is kept five seconds; who accepted the reward, ten minutes
  assert.equal((await get(`/api/block/${hash}`, '10.0.1.1')).status, 200);
  assert.ok(asked.getBlock - before <= 1, `${asked.getBlock - before} more questions for the same block a little later`);
});

test('many old blocks asked for at once: two are searched at a time, forty wait, the rest hear "busy" at once', async () => {
  const answers = await Promise.all(Array.from({ length: 80 }, (_, i) => get(`/api/block/${hex(BigInt(100 + i))}`, `10.1.${i}.1`)));
  const by = (status) => answers.filter((answer) => answer.status === status).length;
  assert.equal(by(200), 42, answers.map((answer) => answer.status).join(' '));
  assert.equal(by(503), 38);
  assert.equal(answers.find((answer) => answer.status === 503).headers.get('retry-after'), '5');
});

test('one address asks sixty at once of what reads the database, and is slowed from then on; the figures every page asks for are not counted', async () => {
  const statuses = [];
  for (let i = 0; i < 70; i += 1) statuses.push((await get('/api/blocks', '10.2.0.1')).status);
  // (sixty, and the one or two that came back while they were asked: two a second)
  const through = statuses.filter((status) => status === 200).length;
  assert.ok(through >= 60 && through <= 62 && statuses.slice(-5).every((status) => status === 429), statuses.join(' '));
  assert.equal((await get('/api/blocks', '10.2.0.2')).status, 200, 'another address is not held up');
  for (let i = 0; i < 200; i += 1) assert.equal((await get('/api/summary', '10.2.0.1')).status, 200);
});

test('pages that open at once share one reading, and one address holds six open at most', async () => {
  const before = asked.latestBlocks;
  const closing = new AbortController();
  const open = (ip) => fetch(`${at}/api/live`, { headers: { 'x-visitor': ip }, signal: closing.signal });
  const many = await Promise.all(Array.from({ length: 40 }, (_, i) => open(`10.3.${i}.1`)));
  assert.ok(many.every((page) => page.status === 200));
  await pause(100);
  assert.ok(asked.latestBlocks - before <= 2, `${asked.latestBlocks - before} readings for forty pages`);
  const own = [];
  for (let i = 0; i < 8; i += 1) own.push((await open('10.4.0.1')).status);
  assert.deepEqual(own, [200, 200, 200, 200, 200, 200, 429, 429]);
  closing.abort();
  await pause(300);
  assert.equal((await fetch(`${at}/api/live`, { headers: { 'x-visitor': '10.4.0.1' }, signal: AbortSignal.timeout(500) }).then((page) => page.status, () => 0)), 200, 'a page that was closed gives its place back');
});

test('with no proxy named, the limits go by the connection itself', async () => {
  // (asked without the header: every request of this test comes from this computer)
  const statuses = [];
  for (let i = 0; i < 70; i += 1) statuses.push((await fetch(`${at}/api/txs`)).status);
  assert.ok(statuses.slice(0, 60).every((status) => status === 200) && statuses.slice(-5).every((status) => status === 429), statuses.join(' '));
  setTimeout(() => process.exit(process.exitCode ?? 0), 200);
});
