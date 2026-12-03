// -----------------------------------------------------------------------------
// The app on a REAL moving clock (sped up 10 times): an unreadable /data read
// again every 10 s (never early; late under load by 2 s of real time at most),
// a synthesis aborted at 25 s, nothing left running after stop. The exact
// times (the abort well before the 30 s of Gladys) are proven on the virtual
// clock (test/app.test.js); here only what a real clock can show under load.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { InworldTtsApp } from '../src/app.js';
import { createMemoryStore } from '../src/store.js';
import { realClock, waitFor } from './helpers/clock.js';
import { CONFIG, SELECTOR, fakeSpeech, hangUntilAbort, memoryLogger } from './helpers/app.js';

const SPEED = 10;
// How late a timer may fire on a loaded machine: 2 s of real time.
const LATE = 2_000 * SPEED;

test('real clock: /data read again every 10 s; a request aborted at 25 s; nothing after stop', async (t) => {
  const clock = realClock({ speed: SPEED });
  const store = createMemoryStore();
  store.unreadable = true;
  const reads = [];
  const load = store.load;
  store.load = () => {
    reads.push(clock.monotonic());
    return load();
  };
  const tts = fakeSpeech(hangUntilAbort);
  const gladys = createFakeGladys({ selector: SELECTOR, config: CONFIG });
  const app = new InworldTtsApp({
    gladys,
    store,
    createSpeech: tts.create,
    logger: memoryLogger(),
    now: clock.monotonic,
    wallNow: clock.now,
    timers: clock.timers,
  });
  t.after(async () => {
    await Promise.race([app.stop(), new Promise((resolve) => setTimeout(resolve, 500))]);
    clock.close();
  });
  await app.start();
  const started = clock.monotonic();
  let answeredAt;
  const ack = gladys.fake.ttsSynthesize('Hello', 'en').then((r) => {
    answeredAt = clock.monotonic();
    return r;
  });
  await waitFor(() => reads.length >= 4, '4 reads of /data', 20_000); // 3 s of real time expected
  const gaps = reads.slice(1).map((at, i) => at - reads[i]);
  for (const gap of gaps) assert.ok(gap >= 9_900 && gap <= 10_000 + LATE, `gap ${gap}`);
  // The hanging request: aborted at 25 s, never early.
  const result = await ack;
  const took = answeredAt - started;
  assert.equal(result.success, false);
  assert.ok(took >= 24_900 && took <= 25_000 + LATE, `took ${took}`);
  assert.equal(tts.calls[0].signal.aborted, true);

  await app.stop();
  const count = reads.length;
  await new Promise((resolve) => setTimeout(resolve, 1500)); // 15 s simulated
  assert.equal(reads.length, count, 'no read after stop');
  assert.equal(clock.live, 0, 'no timer left');
});
