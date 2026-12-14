import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname } from 'node:path';
import { NETWORK, ADDRESS_WORD, PORT, HOST, WEB_DIR, VISITOR_HEADER } from './config.js';
import { call } from './rpc.js';
import * as db from './db.js';
import * as node from './node.js';
import { startPruning } from './prune.js';
import { nodes, startCounting } from './nodes.js';
import { blockReward, nextReward, dah, MAX_SUPPLY, BPS } from './schedule.js';
import { readPublicAddress, isPrivateAddress } from './address.js';
import { Busy, kept, pace, seats } from './limits.js';

const app = new Hono();
app.use('/api/*', cors());
app.use('/info/*', cors());

const HEX64 = /^[0-9a-f]{64}$/;
const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : d; };

// Node figures change ten times a second; one read a second is plenty for everyone. When the node
// does not answer, the figures it gave last stay up: the pages and the supply links for listing
// sites keep their numbers through a node restart or a slow node. Only a server that has never
// had an answer has nothing to show.
let cached = { at: 0, value: null, pending: null };
async function chain() {
  if (cached.value && Date.now() - cached.at < 1000) return cached.value;
  if (!cached.pending) {
    cached.pending = (async () => {
      const [dag, supply, info, server] = await Promise.all([
        call('getBlockDagInfo'), call('getCoinSupply'), call('getInfo'), call('getServerInfo'),
      ]);
      cached = { at: Date.now(), value: { dag, supply, info, server }, pending: null };
      return cached.value;
    })().catch((e) => { cached.pending = null; throw e; });
  }
  const last = cached.value;
  if (!last) return cached.pending;
  // With figures to fall back on, a slow node is given a moment, not its whole time-out
  let timer;
  const patience = new Promise((done) => { timer = setTimeout(() => done(last), 1500); });
  return Promise.race([cached.pending.catch(() => last), patience]).finally(() => clearTimeout(timer));
}

async function summary() {
  const { dag, supply, info, server } = await chain();
  const daa = BigInt(dag.virtualDaaScore);
  const reward = blockReward(daa);
  const next = nextReward(daa);
  const circulating = BigInt(supply.circulatingSompi);
  const tip = await db.indexedTip().catch(() => null);
  return {
    network: NETWORK,
    addressWord: ADDRESS_WORD,
    synced: !!server.isSynced,
    nodeVersion: server.serverVersion,
    blocks: Number(daa),
    difficulty: Number(dag.difficulty),
    hashrate: Number(dag.difficulty) * 2 * Number(BPS), // hashes a second
    mempool: Number(info.mempoolSize),
    tipTime: Number(dag.pastMedianTime),
    supply: {
      circulating: dah(circulating),
      total: dah(circulating),
      max: dah(MAX_SUPPLY),
      percent: Number((circulating * 1_000_000n) / MAX_SUPPLY) / 10_000,
    },
    reward: {
      perBlock: dah(reward),
      perSecond: dah(reward * BPS),
      next: { atBlock: Number(next.atDaaScore), perBlock: dah(next.reward), blocksLeft: Number(next.atDaaScore - daa) },
    },
    indexer: tip,
  };
}

// What went wrong is written to the log and not handed out: a database's or a network's own
// words can name the machine they came from.
const guard = (fn) => async (c) => {
  try { return await fn(c); } catch (e) {
    // More was asked for at once than the server takes on: said as that, and nothing for the log
    if (e instanceof Busy) return c.json({ error: 'busy, try again in a moment' }, e.status, { 'retry-after': '5' });
    console.error(`${c.req.path}: ${e?.stack || e}`);
    return c.json({ error: 'not available right now' }, 503);
  }
};

// ---- how fast one visitor may ask ----
// The address a request came from: as the proxy in front names it where there is one
// (VISITOR_HEADER, which a visitor cannot set himself behind that proxy), else the connection's own
const visitor = (c) => {
  const named = VISITOR_HEADER && c.req.header(VISITOR_HEADER);
  if (named) return named;
  try { return getConnInfo(c).remote.address || 'unknown'; } catch { return 'unknown'; }
};
// What reads the database or the node for each request: 60 at once from one address, then two a
// second. The figures every page and listing site asks for (summary, supply, nodes) are read
// once a second for everybody and are not counted.
const asks = pace({ perMinute: 120, burst: 60 });
const paced = async (c, next) => {
  if (!asks(visitor(c))) return c.json({ error: 'too many requests, try again in a moment' }, 429, { 'retry-after': '10' });
  return next();
};
for (const path of ['/api/blocks', '/api/block/*', '/api/txs', '/api/tx/*', '/api/address/*', '/api/search']) app.use(path, paced);

// ---- listing sites: plain numbers, in DAH ----
const plain = (pick) => guard(async (c) => c.text(pick(await summary())));
app.get('/api/supply/circulating', plain((s) => s.supply.circulating));
app.get('/api/supply/total', plain((s) => s.supply.total));
app.get('/api/supply/max', plain((s) => s.supply.max));
// the same under the paths Kaspa's public API uses, which listing sites and tools already know
app.get('/info/coinsupply/circulating', plain((s) => s.supply.circulating));
app.get('/info/coinsupply/total', plain((s) => s.supply.total));
app.get('/info/coinsupply/max', plain((s) => s.supply.max));
app.get('/info/coinsupply', guard(async (c) => { const s = await summary(); return c.json({ circulatingSupply: s.supply.circulating, totalSupply: s.supply.total, maxSupply: s.supply.max }); }));

// ---- explorer ----
app.get('/api/summary', guard(async (c) => c.json(await summary())));

app.get('/api/blocks', guard(async (c) => c.json(await db.latestBlocks(clamp(c.req.query('limit'), 1, 100, 20), c.req.query('before') ? clamp(c.req.query('before'), 0, Number.MAX_SAFE_INTEGER, 0) : null))));

app.get('/api/block/:hash', guard(async (c) => {
  const hash = c.req.param('hash').toLowerCase();
  if (!HEX64.test(hash)) return c.json({ error: 'not a block hash' }, 400);
  // The database has the newest blocks; the node has every block. A block the database has without
  // all of its transactions (its reward was cleaned up, or is not written yet) is also read at the node.
  let b = await db.block(hash);
  if (!b) b = await node.block(hash);
  else if (b.transactions.length < b.txCount) b = (await node.block(hash).catch(() => null)) ?? b;
  return b ? c.json(b) : c.json({ error: 'not found' }, 404);
}));

app.get('/api/txs', guard(async (c) => c.json(await db.latestTxs(clamp(c.req.query('limit'), 1, 100, 20), c.req.query('rewards') === '1'))));

app.get('/api/tx/:id', guard(async (c) => {
  const id = c.req.param('id').toLowerCase();
  if (!HEX64.test(id)) return c.json({ error: 'not a transaction id' }, 400);
  // An old reward is no longer in the database. A link from its block's page names the block
  // (?block=), and the transaction is read out of that block at the node.
  const from = (c.req.query('block') || '').toLowerCase();
  const t = await db.tx(id) ?? (HEX64.test(from) ? await node.tx(from, id) : null);
  return t ? c.json(t) : c.json({ error: 'not found' }, 404);
}));

app.get('/api/address/:address', guard(async (c) => {
  const address = c.req.param('address').toLowerCase();
  const parsed = readPublicAddress(address);
  if (!parsed) return c.json({ error: isPrivateAddress(address) ? 'private' : 'not an address' }, 400);
  const before = c.req.query('before') ? clamp(c.req.query('before'), 0, Number.MAX_SAFE_INTEGER, 0) : null;
  const [balance, txs, count] = await Promise.all([
    call('getBalanceByAddress', { address }).then((r) => dah(r.balance)).catch(() => null),
    db.addressTxs(parsed.body, clamp(c.req.query('limit'), 1, 100, 25), before),
    db.addressTxCount(parsed.body),
  ]);
  const transactions = txs.map((t) => {
    let net = 0n;
    for (const o of t.outputs) if (o.address === address && o.amount != null) net += BigInt(o.amount);
    for (const i of t.inputs) if (i.address === address && i.amount != null) net -= BigInt(i.amount);
    return { ...t, net: net.toString() };
  });
  return c.json({ address, balance, txCount: count, transactions });
}));

// ---- live: one read a second on the server, pushed to every open page ----
const HOME_ROWS = 10;
const listeners = new Set();
let lastLive = null;
async function readLive() {
  const [s, blocks, txs, rewards] = await Promise.all([summary(), db.latestBlocks(HOME_ROWS), db.latestTxs(HOME_ROWS, false), db.latestTxs(HOME_ROWS, true)]);
  return JSON.stringify({ summary: s, blocks, txs, rewards });
}
setInterval(async () => {
  if (!listeners.size) return;
  try {
    const data = await readLive();
    if (data === lastLive) return;
    lastLive = data;
    for (const send of listeners) send(data);
  } catch { /* the node or the database is away; pages keep what they have */ }
}, 1000);

// A page that opens gets what the pages have now. Everybody who opens in the same second shares
// one reading of it: a thousand pages opened at once are four database reads and not four thousand.
const liveOnce = kept({ most: 1, forMs: 1000 });
// Open pages: six from one address (a browser's own limit for one site), a thousand in all on
// this machine. A page that finds no place asks again by itself, as a browser does.
const pages = seats({ each: 6, all: 1000 });
const opens = pace({ perMinute: 30, burst: 12 });

app.get('/api/live', (c) => {
  const who = visitor(c);
  const leave = opens(who) ? pages(who) : null;
  if (!leave) return c.json({ error: 'too many open pages, try again in a moment' }, 429, { 'retry-after': '10' });
  return streamSSE(c, async (stream) => {
    let open = true;
    const send = (data) => { stream.writeSSE({ data }).catch(() => { open = false; }); };
    const close = () => { open = false; listeners.delete(send); leave(); };
    listeners.add(send);
    stream.onAbort(close);
    try { send(await liveOnce('now', readLive)); } catch { /* first tick will bring it */ }
    while (open) { await stream.sleep(15000); if (open) await stream.writeSSE({ event: 'ping', data: '' }).catch(() => { open = false; }); }
    close();
  });
});

// ---- nodes online: the count, the versions, the public nodes, and the count over time ----
app.get('/api/nodes', guard(async (c) => c.json(await nodes(), 200, { 'cache-control': 'public, max-age=30' })));

app.get('/api/search', guard(async (c) => {
  const text = (c.req.query('q') || '').trim().toLowerCase();
  if (HEX64.test(text)) {
    if (await db.has('blocks', 'hash', text)) return c.json({ type: 'block', value: text });
    if (await db.has('transactions', 'transaction_id', text)) return c.json({ type: 'tx', value: text });
    // a block older than the database keeps; with the node away the search says none, as it did before
    if (await node.hasBlock(text).catch(() => false)) return c.json({ type: 'block', value: text });
    return c.json({ type: 'none' });
  }
  if (readPublicAddress(text)) return c.json({ type: 'address', value: text });
  if (isPrivateAddress(text)) return c.json({ type: 'private' });
  return c.json({ type: 'none' });
}));

app.get('/api/*', (c) => c.json({ error: 'not found' }, 404));

// ---- the web pages (a built single-page app) ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain' };
app.get('*', async (c) => {
  const path = normalize(decodeURIComponent(new URL(c.req.url).pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(WEB_DIR, path);
  if (!file.startsWith(WEB_DIR)) return c.text('not found', 404);
  try {
    if (!(await stat(file)).isFile()) throw 0;
  } catch { file = join(WEB_DIR, 'index.html'); }
  try {
    const body = await readFile(file);
    const hashed = /\/assets\//.test(file);
    return c.body(body, 200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache' });
  } catch { return c.text('The web pages are not built yet (cd web && pnpm build).', 404); }
});

serve({ fetch: app.fetch, port: PORT, hostname: HOST }, () => console.log(`dahba explorer (${NETWORK}) on http://${HOST}:${PORT}`));
startPruning();
startCounting();
