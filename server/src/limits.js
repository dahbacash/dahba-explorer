// What keeps one visitor, or many at once, from making the server work without end: answers that
// are kept for a while, work that is done once for everybody who asks for it at the same moment,
// a limit on how much of the slow kind runs at once, and a limit on how fast one address may ask.
// Nothing here knows the node or the database.

/**
 * Answers kept by key: at most `most` of them, each for `forMs` (0 = for as long as it is among
 * the newest `most`). Whoever asks while the answer is being made waits for that one making and
 * starts no second. An answer `keep` says no to (an answer that may still change) is handed out
 * and not kept; a making that fails is not kept either.
 */
export function kept({ most, forMs = 0, keep = () => true }) {
  const answers = new Map(); // key → { at, value }, the oldest first
  const making = new Map(); // key → promise
  return async function once(key, make) {
    const had = answers.get(key);
    if (had && (!forMs || Date.now() - had.at < forMs)) {
      // The newest asked for are the last to go
      answers.delete(key);
      answers.set(key, had);
      return had.value;
    }
    const pending = making.get(key);
    if (pending) return pending;
    const mine = (async () => {
      try {
        const value = await make();
        if (keep(value)) {
          answers.delete(key);
          answers.set(key, { at: Date.now(), value });
          while (answers.size > most) answers.delete(answers.keys().next().value);
        }
        return value;
      } finally {
        making.delete(key);
      }
    })();
    making.set(key, mine);
    return mine;
  };
}

/** Said to whoever asks for more than the server takes on: the answer is 503 or 429, not an error of the server */
export class Busy extends Error {
  constructor(status = 503) {
    super('busy');
    this.status = status;
  }
}

/**
 * At most `atOnce` of the work behind it runs at a time, and at most `waiting` more wait their
 * turn. Past that it is refused at once (`Busy`): a queue without an end only moves the wait.
 */
export function gate({ atOnce, waiting }) {
  let running = 0;
  const queue = [];
  const next = () => {
    running -= 1;
    const turn = queue.shift();
    if (turn) turn();
  };
  return async function through(work) {
    if (running >= atOnce) {
      if (queue.length >= waiting) throw new Busy();
      await new Promise((turn) => queue.push(turn));
    }
    running += 1;
    try {
      return await work();
    } finally {
      next();
    }
  };
}

/**
 * How fast one key (an internet address) may ask: `burst` at once, and `perMinute` from then on.
 * `take(key)` says whether this one is let through. The keys of at most `most` askers are held;
 * the ones that asked longest ago are forgotten first, and a forgotten one starts full again.
 */
export function pace({ perMinute, burst, most = 20000, now = () => Date.now() }) {
  const askers = new Map(); // key → { left, at }
  return function take(key, cost = 1) {
    const time = now();
    const asker = askers.get(key) ?? { left: burst, at: time };
    asker.left = Math.min(burst, asker.left + ((time - asker.at) / 60000) * perMinute);
    asker.at = time;
    askers.delete(key);
    askers.set(key, asker);
    while (askers.size > most) askers.delete(askers.keys().next().value);
    if (asker.left < cost) return false;
    asker.left -= cost;
    return true;
  };
}

/**
 * How many of something one key holds open at the same time, and how many are open in all.
 * `enter(key)` answers a function that gives the place back, or null when there is no place.
 */
export function seats({ each, all }) {
  const held = new Map();
  let total = 0;
  return function enter(key) {
    const mine = held.get(key) ?? 0;
    if (mine >= each || total >= all) return null;
    held.set(key, mine + 1);
    total += 1;
    let left = false;
    return () => {
      if (left) return;
      left = true;
      total -= 1;
      const now = (held.get(key) ?? 1) - 1;
      if (now > 0) held.set(key, now);
      else held.delete(key);
    };
  };
}
