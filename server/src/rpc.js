// A small client for the node's JSON wRPC (plain JSON over a WebSocket). Reconnects by itself.
import { NODE_WS } from './config.js';

let ws = null;
let opening = null;
let nextId = 1;
const waiting = new Map();

// Amounts go beyond what a JS number holds exactly: keep long integers as strings. A text of the
// answer is stepped over whole, so digits inside one (a peer's own name for its program, say) stay
// as they are and the answer stays readable whatever a peer calls itself.
export const parse = (text) => JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|(?<![\w.+-])-?\d{16,}(?![\w.])/g, (found) => (found[0] === '"' ? found : `"${found}"`)));

function open() {
  if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve();
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const socket = new WebSocket(NODE_WS);
    socket.onopen = () => { ws = socket; opening = null; resolve(); };
    socket.onmessage = (m) => {
      let msg;
      try { msg = parse(String(m.data)); } catch { return; }
      const w = waiting.get(msg.id);
      if (!w) return;
      waiting.delete(msg.id);
      clearTimeout(w.timer);
      // `answered`: the node is there and said no (an unknown block, say), unlike a node that is away
      if (msg.error) w.reject(Object.assign(new Error(msg.error.message || 'node error'), { answered: true }));
      else w.resolve(msg.params);
    };
    const drop = () => {
      if (ws === socket) ws = null;
      if (opening) { opening = null; reject(new Error('node not reachable')); }
      for (const [id, w] of waiting) { clearTimeout(w.timer); w.reject(new Error('node connection lost')); waiting.delete(id); }
    };
    socket.onclose = drop;
    socket.onerror = drop;
  });
  return opening;
}

export async function call(method, params = {}) {
  await open();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`node timeout: ${method}`)); }, 8000);
    waiting.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

/** One question to one node at `url`, on a connection of its own that is closed after the answer */
export function callAt(url, method, params = {}, wait = 8000) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const end = (settle, value) => { clearTimeout(timer); try { socket.close(); } catch { /* closed already */ } settle(value); };
    const timer = setTimeout(() => end(reject, new Error(`node timeout: ${method}`)), wait);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
    socket.onmessage = (m) => {
      let msg;
      try { msg = parse(String(m.data)); } catch { return; }
      if (msg.id !== 1) return;
      if (msg.error) end(reject, new Error(msg.error.message || 'node error'));
      else end(resolve, msg.params);
    };
    socket.onerror = () => end(reject, new Error('node not reachable'));
    socket.onclose = () => end(reject, new Error('node connection lost'));
  });
}
