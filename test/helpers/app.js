// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted Inworld (no network) and
// the virtual clock: nothing fires by itself, `clock.advance(ms)` moves the
// time and runs the timers due on the way.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { InworldTtsApp } from '../../src/app.js';
import { SpeechError } from '../../src/inworld.js';
import { createMemoryStore } from '../../src/store.js';
import { settle, testClock } from './clock.js';

export const SELECTOR = 'inworld-tts';
// Made-up keys and voices: never real ones. The keys are built at run time
// (Base64 of "id:secret" like the Portal ones) so no file holds a string in
// the shape of a real Inworld key.
export const KEY = Buffer.from(['test-id', 'not-a-real-secret'].join(':')).toString('base64');
export const KEY_2 = Buffer.from(['other-id', 'still-not-real'].join(':')).toString('base64');
export const VOICE_FR = 'Mathieu';
export const VOICE_EN = 'Dennis';
export const VOICE_DE = 'Johanna';
export const CONFIG = { api_key: KEY, voice_fr: VOICE_FR, voice_en: VOICE_EN, voice_de: VOICE_DE };
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
// 2026-11-11 10:00 UTC.
export const START = Date.UTC(2026, 10, 11, 10, 0, 0);

export const MP3 = Buffer.from('ID3fake-mp3-bytes');

export function memoryLogger() {
  const lines = [];
  const log = (level) => (msg) => lines.push(`${level} ${msg}`);
  return { lines, info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') };
}

/**
 * A scripted Inworld factory: `answer(call)` -> `{ audio, characters? }` or a promise
 * of it, or throws (a SpeechError). `calls` records every request (text,
 * voice, model, speed, locale, signal, client options).
 */
export function fakeSpeech(answer = () => ({ audio: MP3 })) {
  const tts = { answer, calls: [], clients: [], destroyed: 0 };
  tts.create = (options) => {
    const client = {
      options,
      synthesize: async (request) => {
        const call = { ...request, options };
        tts.calls.push(call);
        return tts.answer(call);
      },
      destroy: () => {
        tts.destroyed += 1;
      },
    };
    tts.clients.push(client);
    return client;
  };
  return tts;
}

/** A promise that never settles unless the signal aborts it. */
export function hangUntilAbort(call) {
  return new Promise((_, reject) => {
    call.signal.addEventListener('abort', () =>
      reject(new SpeechError('timeout', { code: 'timeout' })),
    );
  });
}

export async function makeApp({
  config = CONFIG,
  store = createMemoryStore(),
  tts = fakeSpeech(),
  clock = testClock({ start: START }),
  gladys = createFakeGladys({ selector: SELECTOR, config }),
  connect = true,
} = {}) {
  const logger = memoryLogger();
  const app = new InworldTtsApp({
    gladys,
    store,
    createSpeech: tts.create,
    logger,
    now: clock.monotonic,
    wallNow: clock.now,
    timers: clock.timers,
    userAgent: 'gladys-inworld-tts/test',
  });
  if (connect) {
    await app.start();
    await settle();
  }
  return { app, gladys, store, tts, clock, logger };
}

/** The last connection status: [connected, english message]. */
export function lastStatus(gladys) {
  const s = gladys.fake.connectionStatus;
  return s ? [s.connected, s.message?.en ?? ''] : undefined;
}

export { settle };
