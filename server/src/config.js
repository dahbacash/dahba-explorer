const env = process.env;

export const NETWORK = (env.NETWORK || 'mainnet').toLowerCase();
const WORDS = { mainnet: 'dahba', testnet: 'dahbatest', simnet: 'dahbasim', devnet: 'dahbadev' };
if (!WORDS[NETWORK]) throw new Error(`unknown NETWORK ${NETWORK}`);

/** The word every address of this network starts with, followed by `1` */
export const ADDRESS_WORD = WORDS[NETWORK];
export const NODE_WS = env.NODE_WS || 'ws://127.0.0.1:28110'; // the node's JSON wRPC port
export const DATABASE_URL = env.DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:54329/dahba';
export const PORT = Number(env.PORT || 8600);
export const HOST = env.HOST || '127.0.0.1';
export const WEB_DIR = env.WEB_DIR || new URL('../../web/dist', import.meta.url).pathname;
// Where the server stands behind a proxy: the header in which that proxy names the address a
// request came from. The limits by address go by it (server/src/main.js). Unset, they go by the
// address of the connection itself, which is the visitor's where no proxy stands in front.
export const VISITOR_HEADER = (env.VISITOR_HEADER || '').toLowerCase();

// The nodes that take connections from outside, and where each stands: "place|latitude|longitude",
// with ";" between two. The first is the node this server asks. The nodes page puts them on its map.
export const PUBLIC_NODES = (env.PUBLIC_NODES || '').split(';').map((text) => text.split('|')).filter((p) => p.length === 3 && p[0].trim())
  .map(([place, lat, lon]) => ({ place: place.trim(), lat: Number(lat), lon: Number(lon), nodes: 1 }));

// Counting the nodes when the public node is several machines of ours behind one address
// (server/src/nodes.js). OWN_NODES: names, with "," between two, that answer with the private
// address of each of the operator's other machines that runs a node. OWN_PING_MS:
// a peer that answers a node's ping within so many milliseconds stands in the same building and
// is one of ours. Unset, every peer counts as a node of its own.
export const OWN_NODES = (env.OWN_NODES || '').split(',').map((name) => name.trim()).filter(Boolean);
export const OWN_PING_MS = env.OWN_PING_MS === undefined || env.OWN_PING_MS === '' ? null : Number(env.OWN_PING_MS);
