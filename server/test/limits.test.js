// node --test server/test/limits.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { Busy, gate, kept, pace, seats } from '../src/limits.js';

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

test('an answer asked for by many at once is made once, and kept', async () => {
  let made = 0;
  const once = kept({ most: 2 });
  const make = async () => { made += 1; await pause(20); return 'answer'; };
  assert.deepEqual(await Promise.all([once('a', make), once('a', make), once('a', make)]), ['answer', 'answer', 'answer']);
  assert.equal(await once('a', make), 'answer');
  assert.equal(made, 1);
});

test('no more answers are kept than said, and the newest asked for stay', async () => {
  let made = 0;
  const once = kept({ most: 2 });
  const make = async () => (made += 1);
  await once('a', make); await once('b', make); await once('a', make); await once('c', make);
  assert.equal(made, 3);
  await once('a', make);
  assert.equal(made, 3, 'a was asked for after b and stays');
  await once('b', make);
  assert.equal(made, 4, 'b went');
});

test('an answer is kept for its time and no longer; one that may still change, or failed, is not kept', async () => {
  let made = 0;
  const short = kept({ most: 5, forMs: 30 });
  await short('a', async () => (made += 1)); await short('a', async () => (made += 1));
  assert.equal(made, 1);
  await pause(40);
  await short('a', async () => (made += 1));
  assert.equal(made, 2);
  const found = kept({ most: 5, keep: (value) => value !== null });
  let asked = 0;
  assert.equal(await found('a', async () => { asked += 1; return null; }), null);
  assert.equal(await found('a', async () => { asked += 1; return 'by'; }), 'by');
  assert.equal(await found('a', async () => { asked += 1; return 'other'; }), 'by');
  assert.equal(asked, 2);
  await assert.rejects(found('b', async () => { throw new Error('away'); }));
  assert.equal(await found('b', async () => 'there'), 'there');
});

test('so much work runs at once, so much waits, and the rest is refused at once', async () => {
  const through = gate({ atOnce: 2, waiting: 1 });
  let running = 0, most = 0;
  const work = async () => { running += 1; most = Math.max(most, running); await pause(30); running -= 1; return 'done'; };
  const all = await Promise.allSettled([through(work), through(work), through(work), through(work)]);
  assert.deepEqual(all.map((one) => one.status), ['fulfilled', 'fulfilled', 'fulfilled', 'rejected']);
  assert.ok(all[3].reason instanceof Busy && all[3].reason.status === 503);
  assert.equal(most, 2);
  // Work that fails gives its place back
  await assert.rejects(through(async () => { throw new Error('away'); }));
  assert.equal(await through(work), 'done');
});

test('one address asks so many at once and so many a minute from then on; another address is not held up', () => {
  let time = 0;
  const take = pace({ perMinute: 60, burst: 3, now: () => time });
  assert.deepEqual([take('a'), take('a'), take('a'), take('a')], [true, true, true, false]);
  assert.equal(take('b'), true);
  time += 1000;
  assert.deepEqual([take('a'), take('a')], [true, false], 'one a second comes back');
  time += 600_000;
  assert.deepEqual([take('a'), take('a'), take('a'), take('a')], [true, true, true, false], 'never more than the burst');
});

test('the askers held are so many at most', () => {
  const take = pace({ perMinute: 60, burst: 1, most: 2, now: () => 0 });
  assert.equal(take('a'), true); assert.equal(take('a'), false);
  take('b'); take('c');
  assert.equal(take('a'), true, 'a was forgotten and starts full');
});

test('so many open pages for one address and in all, and a place given back is free again', () => {
  const enter = seats({ each: 2, all: 3 });
  const [a1, a2] = [enter('a'), enter('a')];
  assert.ok(a1 && a2);
  assert.equal(enter('a'), null);
  const b1 = enter('b');
  assert.ok(b1);
  assert.equal(enter('c'), null, 'the house is full');
  a1(); a1();
  assert.ok(enter('c'), 'given back once, however often it is said');
  assert.equal(enter('b'), null);
});
