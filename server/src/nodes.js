// The nodes that are online, counted at the public node.
//
// Every app and every miner runs a node, and each connects to the network's public node. So that
// node's list of connected peers, plus itself, is the count. Read once a minute; one figure is
// written to the database every five minutes (table node_counts) for the chart, kept a year.
//
// The public node can be several machines of one operator behind one address, which are each
// other's peers: counted peer by peer, those machines would be counted several times over. The node hands out no peer's id or address (--hidepeers),
// so the same node cannot be told apart at two machines. What can be told is how fast a peer
// answers a ping: a machine in the same building answers within a millisecond or two, an app
// behind Tor or anywhere on the internet takes far longer. So, with OWN_PING_MS set:
//   - every machine behind the node's name is asked (a private name answers with all of them)
//   - a peer that answers within OWN_PING_MS is one of ours and is not counted as a peer
//   - ours are counted from the names instead: the machines that answered, plus the machines
//     behind OWN_NODES
// A machine of ours in another place answers a ping as slowly as a stranger does. It is told by
// its connection instead: two of our machines that are each other's peers both say when the
// connection between them began, the one that made it and the one that took it, to within a
// second (LINK_BEGAN_WITHIN). A pair of that kind is one of our own connections.
//
// A public node of somebody else is seen the same way: our machines connect out to nodes that
// take connections, so a peer of that kind which is not ours is a public node. The same one can
// be a peer of several of our machines, so the most that one machine has is taken. Where it
// stands is not known (no address is handed out), so it is counted and not put on the map.
//
// A peer's first ping is two minutes after it connects, so a newcomer shows two minutes late
// rather than one of ours showing twice. A node of somebody else in the same building as ours
// would be missed, and one connected to two of our machines counted twice; neither exists today.
//
// What is handed out: the count, how many run which version, and the public nodes with their
// place. Never a peer's address. The node does not know one anyway: a peer reaches it through
// the host's edge, and an app goes through Tor before that.
import { resolve6 } from 'node:dns/promises';
import { call, callAt } from './rpc.js';
import { pool } from './db.js';
import { PUBLIC_NODES, NODE_WS, OWN_NODES, OWN_PING_MS } from './config.js';

const READ_EVERY = 60_000;
const LINK_BEGAN_WITHIN = 1500; // ms between the two ends' word of when one connection began
const WRITE_EVERY = 5 * 60_000;
const KEEP_DAYS = 365;

let latest = null; // { at, nodes, public, versions, places }

// "/dahbad:2.1.0/dahbad:2.1.0/" → "2.1.0"; another program keeps its name: "/other:1.0(x)/" → "other 1.0"
// The words are a peer's own and are shown on a page: only letters, figures, dots and dashes are
// taken, and no more than 24 of them.
export function versionOf(userAgent) {
  const m = /^\/?([^:/]+):([^/(]+)/.exec(userAgent || '');
  if (!m) return 'unknown';
  const plain = (text) => text.replace(/[^A-Za-z0-9.-]/g, '').slice(0, 24);
  const [name, version] = [plain(m[1]), plain(m[2])];
  if (!name || !version) return 'unknown';
  return name === 'dahbad' ? version : `${name} ${version}`;
}

/**
 * The count from what each machine answered. `machines`: [{ version, peers: [{ userAgent, ping, outbound, began }] }]
 * (`began`: when the connection to the peer began, ms), `others`: how many more machines of ours run a node,
 * `ownPing`: see OWN_PING_MS (null: every peer counts).
 */
export function tally(machines, others = 0, ownPing = null) {
  // The connections between two of our machines that are far apart: made by one, taken by another, at one time
  const linked = new Set();
  if (ownPing !== null) {
    const slow = (peer) => Number(peer.ping) > ownPing && Number.isFinite(peer.began) && !linked.has(peer);
    for (const maker of machines) {
      for (const made of maker.peers.filter((peer) => peer.outbound && slow(peer))) {
        const taken = machines.filter((taker) => taker !== maker).flatMap((taker) => taker.peers)
          .filter((peer) => !peer.outbound && slow(peer) && Math.abs(peer.began - made.began) <= LINK_BEGAN_WITHIN)
          .sort((a, b) => Math.abs(a.began - made.began) - Math.abs(b.began - made.began))[0];
        if (taken) { linked.add(made); linked.add(taken); }
      }
    }
  }
  const counts = new Map();
  const add = (into, version, n = 1) => into.set(version, (into.get(version) || 0) + n);
  const ours = new Map(); // the versions our own machines show as peers
  let reached = 0; // public nodes of others: the most that one of our machines is connected out to
  for (const machine of machines) {
    add(counts, machine.version || 'unknown'); // a node that was asked is a node too
    let out = 0;
    for (const peer of machine.peers) {
      const version = versionOf(peer.userAgent);
      if (ownPing !== null && (Number(peer.ping) <= ownPing || linked.has(peer))) add(ours, version);
      else {
        add(counts, version);
        if (ownPing !== null && peer.outbound) out++;
      }
    }
    reached = Math.max(reached, out);
  }
  if (ownPing !== null && others > 0) {
    // A machine that is not asked says no version itself: it runs what most of ours run
    const commonest = [...ours].sort((a, b) => b[1] - a[1])[0]?.[0] ?? machines[0]?.version ?? 'unknown';
    add(counts, commonest, others);
  }
  const versions = [...counts].map(([version, nodes]) => ({ version, nodes })).sort((a, b) => b.nodes - a.nodes || (a.version < b.version ? 1 : -1));
  return { nodes: versions.reduce((sum, v) => sum + v.nodes, 0), versions, reached };
}

const addresses = (name) => resolve6(name).catch(() => []);

async function ask(question) {
  const [peers, server] = await Promise.all([question('getConnectedPeerInfo'), question('getServerInfo')]);
  const asked = Date.now();
  const list = peers.peerInfo ?? peers.peer_info ?? [];
  return {
    version: server.serverVersion ?? server.server_version ?? 'unknown',
    peers: list.map((p) => ({
      userAgent: p.userAgent ?? p.user_agent,
      ping: p.lastPingDuration ?? p.last_ping_duration ?? 0,
      outbound: p.isOutbound ?? p.is_outbound ?? false,
      began: asked - Number(p.timeConnected ?? p.time_connected),
    })),
  };
}

async function read() {
  let machines;
  let others = 0;
  const node = new URL(NODE_WS);
  const behind = OWN_PING_MS === null ? [] : await addresses(node.hostname);
  if (behind.length) {
    const answers = await Promise.allSettled(behind.map((address) => ask((method) => callAt(`${node.protocol}//[${address}]:${node.port}`, method))));
    machines = answers.filter((a) => a.status === 'fulfilled').map((a) => a.value);
    if (!machines.length) throw new Error('no node answered');
    const more = new Set((await Promise.all(OWN_NODES.map(addresses))).flat());
    for (const address of behind) more.delete(address);
    others = more.size;
  } else {
    machines = [await ask(call)];
  }
  const { nodes, versions, reached } = tally(machines, others, OWN_PING_MS);
  latest = { at: Date.now(), nodes, versions, public: (PUBLIC_NODES.length || 1) + reached, places: PUBLIC_NODES };
  return latest;
}

async function write(reading) {
  // One row to a five-minute step: a restart inside a step does not write a second one
  const step = new Date(Math.floor(reading.at / WRITE_EVERY) * WRITE_EVERY);
  await pool.query(`INSERT INTO node_counts (at, nodes) VALUES ($1, $2) ON CONFLICT (at) DO NOTHING`, [step, reading.nodes]);
}

let history = { at: 0, value: null };
async function readHistory() {
  if (history.value && Date.now() - history.at < READ_EVERY) return history.value;
  const points = async (sql) => (await pool.query(sql)).rows.map((r) => [Number(r.t), r.n]);
  // A day in five-minute steps, a week by the hour, a month in four-hour steps (the average of each)
  const [day, week, month] = await Promise.all([
    points(`SELECT extract(epoch FROM at) * 1000 AS t, nodes AS n FROM node_counts WHERE at > now() - interval '24 hours' ORDER BY at`),
    points(`SELECT extract(epoch FROM date_trunc('hour', at)) * 1000 AS t, round(avg(nodes))::int AS n FROM node_counts
            WHERE at > now() - interval '7 days' GROUP BY 1 ORDER BY 1`),
    points(`SELECT extract(epoch FROM date_bin('4 hours', at, TIMESTAMPTZ '2000-01-01')) * 1000 AS t, round(avg(nodes))::int AS n FROM node_counts
            WHERE at > now() - interval '30 days' GROUP BY 1 ORDER BY 1`),
  ]);
  history = { at: Date.now(), value: { day, week, month } };
  return history.value;
}

/** What /api/nodes hands out. Throws while the node has never answered. */
export async function nodes() {
  if (!latest) await read();
  return { ...latest, history: await readHistory().catch(() => ({ day: [], week: [], month: [] })) };
}

export function startCounting() {
  let ready = false;
  const tick = async () => {
    try {
      if (!ready) {
        await pool.query(`CREATE TABLE IF NOT EXISTS node_counts (at timestamptz PRIMARY KEY, nodes integer NOT NULL)`);
        ready = true;
      }
      await write(await read());
      await pool.query(`DELETE FROM node_counts WHERE at < now() - interval '${KEEP_DAYS} days'`);
    } catch { /* the node or the database is away: the last count stays up, the chart gets no point */ }
  };
  tick();
  setInterval(tick, READ_EVERY);
}
