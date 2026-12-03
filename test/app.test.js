// -----------------------------------------------------------------------------
// The provider end to end through the SDK's fake Gladys, with a scripted
// Inworld and the virtual clock: voices, text bound, cache, 24 h limit, pauses,
// refusals, queue, configuration and /data failures, status, secrets.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { billableChars, cleanText, prints } from '../src/app.js';
import { SpeechError } from '../src/inworld.js';
import { FileStore, createMemoryStore } from '../src/store.js';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testClock } from './helpers/clock.js';
import {
  CONFIG,
  HOUR,
  KEY,
  KEY_2,
  MINUTE,
  MP3,
  SECOND,
  SELECTOR,
  START,
  VOICE_DE,
  VOICE_EN,
  VOICE_FR,
  fakeSpeech,
  hangUntilAbort,
  lastStatus,
  makeApp,
  settle,
} from './helpers/app.js';

const AUDIO = `audio/mpeg;base64,${MP3.toString('base64')}`;
const refused = () => {
  throw new SpeechError('refused', { status: 401, code: 'HTTP 401' });
};
const throttled = (retryAfterMs) => () => {
  throw new SpeechError('throttled', { status: 429, code: 'HTTP 429', retryAfterMs });
};
const LIMITED = { ...CONFIG, daily_char_limit: 1000 };
const sum = (usage) => (usage ?? []).reduce((n, [, chars]) => n + chars, 0);

test('a text becomes an MP3 clip in the voice of the language, model and speed sent', async () => {
  const { gladys, tts } = await makeApp({
    config: { ...CONFIG, speed: '1.1', model: 'inworld-tts-2' },
  });
  const fr = await gladys.fake.ttsSynthesize('Bonjour', 'fr');
  assert.deepEqual(fr, { success: true, data: { audio: AUDIO } });
  await gladys.fake.ttsSynthesize('Hello', 'en-GB');
  await gladys.fake.ttsSynthesize('Hallo', 'DE');
  await gladys.fake.ttsSynthesize('Hola', 'es');
  await gladys.fake.ttsSynthesize('Unknown', null);
  assert.deepEqual(
    tts.calls.map((c) => [c.voice, c.locale, c.model, c.speed, c.text]),
    [
      [VOICE_FR, 'fr-FR', 'inworld-tts-2', '1.1', 'Bonjour'],
      [VOICE_EN, 'en-US', 'inworld-tts-2', '1.1', 'Hello'],
      [VOICE_DE, 'de-DE', 'inworld-tts-2', '1.1', 'Hallo'],
      [VOICE_EN, 'en-US', 'inworld-tts-2', '1.1', 'Hola'],
      [VOICE_EN, 'en-US', 'inworld-tts-2', '1.1', 'Unknown'],
    ],
  );
  // One client for the same key, with the user agent of the module.
  assert.equal(tts.clients.length, 1);
  assert.deepEqual(tts.clients[0].options, { key: KEY, userAgent: 'gladys-inworld-tts/test' });
  assert.deepEqual(lastStatus(gladys), [
    true,
    'Inworld answered (model inworld-tts-2); 28 characters sent in the last 24 hours.',
  ]);
});

test('a missing voice: the one of the default language, else Ashley (Inworld needs one)', async () => {
  const { gladys, tts } = await makeApp({
    config: { api_key: KEY, voice_fr: VOICE_FR, default_language: 'fr' },
  });
  await gladys.fake.ttsSynthesize('Hallo', 'de');
  assert.equal(tts.calls[0].voice, VOICE_FR);
  assert.equal(tts.calls[0].locale, 'de-DE', 'the language stays the one asked');
  const none = await makeApp({ config: { api_key: KEY } });
  await none.gladys.fake.ttsSynthesize('Hi', 'en');
  assert.equal(none.tts.calls[0].voice, 'Ashley');
  assert.equal(none.tts.calls[0].model, 'inworld-tts-2-flash');
  assert.equal(none.tts.calls[0].speed, '1');
  const tested = await none.gladys.fake.action('test_voice', { language: 'fr' });
  assert.match(tested.data.message.fr, /voix Ashley/);
  assert.equal(none.tts.calls[1].locale, 'fr-FR');
});

test('voice ids: built-in names (accented too) and workspace voices, trimmed; a pasted Basic prefix taken off', async () => {
  for (const [given, sent] of [
    [' Dennis ', 'Dennis'],
    ['Hélène', 'Hélène'],
    ['He\u0301le\u0300ne', 'Hélène'],
    ['my_workspace__my-voice_2', 'my_workspace__my-voice_2'],
  ]) {
    const { gladys, tts } = await makeApp({ config: { api_key: KEY, voice_en: given } });
    assert.equal((await gladys.fake.ttsSynthesize('Hi', 'en')).success, true, given);
    assert.equal(tts.calls[0].voice, sent, given);
  }
  const basic = await makeApp({ config: { ...CONFIG, api_key: `Basic ${KEY}` } });
  assert.equal((await basic.gladys.fake.ttsSynthesize('Hi', 'en')).success, true);
  assert.equal(basic.tts.clients[0].options.key, KEY);
});

test('control characters become spaces; the text is cut to its bound; empty sends nothing', async () => {
  const { gladys, tts, logger } = await makeApp({ config: { ...CONFIG, max_text_chars: 100 } });
  await gladys.fake.ttsSynthesize(`a\u0000b\u001bc\nd ${'mot '.repeat(40)}`, 'en');
  const sent = tts.calls[0].text;
  assert.equal(sent.slice(0, 7), 'a b c\nd');
  assert.ok(billableChars(sent) <= 100);
  assert.ok(sent.endsWith('mot'), 'cut at a space');
  assert.ok(logger.lines.some((l) => /text cut to \d+ characters \(limit 100\)/.test(l)));
  // An accented letter counts 1 (a UTF-16 code unit), as Inworld bills it.
  await gladys.fake.ttsSynthesize('é'.repeat(150), 'fr');
  assert.equal(tts.calls[1].text, 'é'.repeat(100));
  const empty = await gladys.fake.ttsSynthesize(' \u0000 ', 'fr');
  assert.deepEqual(empty, { success: false, error: 'Rien à dire : le texte est vide.' });
  assert.equal(tts.calls.length, 2);
});

test('cleanText: forbidden code points become spaces; a cut never splits a surrogate pair', () => {
  assert.equal(cleanText('a\uFFFEb\uFFFFc\uD800d', 1000).text, 'a b c d');
  assert.deepEqual(cleanText('ok 😀', 1000), { text: 'ok 😀', cut: false });
  // Never past the 2,000 code units Inworld takes, whatever the bound.
  assert.equal(cleanText('x'.repeat(5000), 4000).text.length, 2000);
  const cut = cleanText(`${'x'.repeat(1999)}😀`, 2000).text;
  assert.equal(cut.length, 1999);
  // 😀 is 2 code units: never half of it.
  assert.equal(cleanText('ab😀😀', 5).text, 'ab😀');
  assert.equal(billableChars('ab😀'), 4);
  // A space in the second half: cut there, never inside a word.
  assert.deepEqual(cleanText('aaaa bbbbbbbb', 8), { text: 'aaaa', cut: true });
  // A long word with no space in its second half is cut on the bound.
  assert.equal(cleanText('a ' + 'x'.repeat(200), 100).text.length, 100);
});

test('the same text in the same voice is served from memory, not billed twice', async () => {
  const { gladys, tts, app, clock } = await makeApp();
  await gladys.fake.ttsSynthesize('Door open', 'en');
  const again = await gladys.fake.ttsSynthesize('Door open', 'en');
  assert.deepEqual(again.data, { audio: AUDIO });
  assert.equal(tts.calls.length, 1);
  assert.equal(app.used(), 9);
  await gladys.fake.ttsSynthesize('Door open', 'fr'); // another voice
  assert.equal(tts.calls.length, 2);
  // 51 other texts: the first one is evicted (50 clips at most).
  for (let i = 0; i < 51; i += 1) await gladys.fake.ttsSynthesize(`Text ${i}`, 'en');
  await gladys.fake.ttsSynthesize('Door open', 'en');
  assert.equal(tts.calls.length, 54);
  // Seven days later the clip is asked again.
  await gladys.fake.ttsSynthesize('Text 50', 'en');
  assert.equal(tts.calls.length, 54);
  await clock.advance(7 * 24 * HOUR + SECOND);
  await gladys.fake.ttsSynthesize('Text 50', 'en');
  assert.equal(tts.calls.length, 55);
});

test('another model or speed is another clip', async () => {
  const { gladys, tts } = await makeApp();
  await gladys.fake.ttsSynthesize('Door open', 'en');
  await gladys.fake.configUpdated({ ...CONFIG, model: 'inworld-tts-2' });
  await gladys.fake.ttsSynthesize('Door open', 'en');
  await gladys.fake.configUpdated({ ...CONFIG, model: 'inworld-tts-2', speed: '0.9' });
  await gladys.fake.ttsSynthesize('Door open', 'en');
  assert.equal(tts.calls.length, 3);
});

test('invalid configuration: nothing sent, the reason in the status, the value never shown', async () => {
  const cases = [
    [{ api_key: 'short0123' }, 'not valid'],
    [{ api_key: `${KEY}\r\nX-Evil: 1` }, 'not valid'],
    [{ api_key: `${KEY.slice(0, 16)} ${KEY.slice(16)}x` }, 'not valid'],
    [{ api_key: 'é'.repeat(32) }, 'not valid'],
    [{ api_key: `Bearer ${KEY}` }, 'not valid'],
    [{ api_key: `${KEY}===` }, 'not valid'],
    [{ ...CONFIG, model: 'inworld-tts-1.5-max' }, 'Unknown Inworld model.'],
    [{ ...CONFIG, model: 'inworld-tts-1' }, 'Unknown Inworld model.'],
    [{ ...CONFIG, model: ['inworld-tts-2'] }, 'Unknown Inworld model.'],
    [{ ...CONFIG, voice_fr: 'not a voice' }, 'A voice is not valid'],
    [{ ...CONFIG, voice_fr: 'evil.voice' }, 'A voice is not valid'],
    [{ ...CONFIG, voice_fr: '../x' }, 'A voice is not valid'],
    [{ ...CONFIG, voice_fr: 'ws:voice' }, 'A voice is not valid'],
    [{ ...CONFIG, voice_fr: 'x'.repeat(129) }, 'A voice is not valid'],
    [{ ...CONFIG, voice_fr: `${VOICE_FR}\r\n` + 'x' }, 'A voice is not valid'],
    [{ ...CONFIG, voice_fr: 12 }, 'A voice is not valid'],
    [{ ...CONFIG, speed: '3' }, 'Unknown speaking speed.'],
    [{ ...CONFIG, daily_char_limit: '12.5' }, 'whole number'],
    [{ ...CONFIG, daily_char_limit: 499 }, 'whole number'],
    [{ ...CONFIG, daily_char_limit: '1000.0' }, 'whole number'],
    [{ ...CONFIG, daily_char_limit: '1e3' }, 'whole number'],
    [{ ...CONFIG, max_text_chars: 2001 }, 'maximum length'],
    [{ ...CONFIG, max_text_chars: '' }, null],
    [{}, 'Enter the API key of your Inworld account'],
  ];
  for (const [config, reason] of cases) {
    const { gladys, tts } = await makeApp({ config });
    const ack = await gladys.fake.ttsSynthesize('Hello', 'en');
    if (reason === null) {
      assert.equal(ack.success, true, 'empty means the default');
      continue;
    }
    assert.equal(ack.success, false);
    assert.equal(tts.calls.length, 0);
    const [connected, message] = lastStatus(gladys);
    assert.equal(connected, false);
    assert.ok(message.includes(reason), message);
    for (const value of Object.values(config)) {
      if ([KEY, VOICE_EN, VOICE_DE].includes(value)) continue;
      assert.ok(!message.includes(String(value)) && !ack.error.includes(String(value)));
    }
  }
});

test('a key refused by Inworld (401): kept refused across a restart, a new key is tried, Test lifts it', async () => {
  const store = createMemoryStore();
  const tts = fakeSpeech(refused);
  const first = await makeApp({ store, tts });
  const ack = await first.gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal(ack.success, false);
  assert.match(ack.error, /Inworld refused this API key/);
  await first.gladys.fake.ttsSynthesize('Hello again', 'en');
  assert.equal(tts.calls.length, 1, 'never sent again by itself');
  assert.equal(lastStatus(first.gladys)[0], false);
  // /data keeps two 8-bit prints of a salted hash, never a key.
  const saved = JSON.stringify(store.data);
  assert.ok(!saved.includes(KEY));
  assert.match(store.data.refused.salt, /^[0-9a-f]{32}$/);
  assert.equal(store.data.refused.fp.length, 2);
  assert.ok(store.data.refused.fp.every((n) => Number.isInteger(n) && n >= 0 && n <= 255));
  // Saving the same key again changes nothing.
  await first.gladys.fake.configUpdated({ ...CONFIG });
  await first.gladys.fake.ttsSynthesize('Hello 3', 'en');
  assert.equal(tts.calls.length, 1);
  await first.app.stop();

  // Restart with the same key: still refused, nothing sent.
  const second = await makeApp({ store, tts });
  assert.match(lastStatus(second.gladys)[1], /Inworld refused this API key/);
  await second.gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal(tts.calls.length, 1);
  // The Test button sends anyway; its success lifts the refusal.
  tts.answer = () => ({ audio: MP3 });
  const tested = await second.gladys.fake.action('test_voice', {});
  assert.equal(tested.success, true);
  assert.match(
    tested.data.message.en,
    new RegExp(`model inworld-tts-2-flash, voice ${VOICE_EN}, 1 KB`),
  );
  assert.equal(tts.calls.length, 2);
  assert.equal(store.data.refused, null);
  await second.gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal(tts.calls.length, 3);
  await second.app.stop();
});

test('a new key after a refusal is always tried; the old client is closed', async () => {
  const tts = fakeSpeech(refused);
  const { gladys } = await makeApp({ tts });
  await gladys.fake.ttsSynthesize('Hello', 'en');
  tts.answer = () => ({ audio: MP3 });
  await gladys.fake.configUpdated({ ...CONFIG, api_key: KEY_2 });
  const ack = await gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal(ack.success, true);
  assert.equal(tts.calls.length, 2);
  assert.equal(tts.destroyed, 1);
  assert.equal(tts.calls[1].options.key, KEY_2);
});

/** Keys that differ from KEY only in their last 3 characters. */
function* candidates() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (const a of abc)
    for (const b of abc) for (const c of abc) yield `${KEY.slice(0, 29)}${a}${b}${c}`;
}

/** Two keys whose two prints coincide under `salt` (birthday search, bounded). */
function twinKeys(salt) {
  const seen = new Map();
  for (let i = 0; i < 20_000; i += 1) {
    const key = `${KEY.slice(0, 24)}${String(i).padStart(8, '0')}`;
    const id = prints(salt, { key }).join(',');
    if (seen.has(id)) return [seen.get(id), key];
    seen.set(id, key);
  }
  return undefined;
}

test('a new key sharing both prints of a refused one is still tried in the same process', async () => {
  const salt = '0123456789abcdef0123456789abcdef';
  // Two prints coincide for about 1 pair of keys in 65,536: 20,000 keys hold many pairs.
  const pair = twinKeys(salt);
  assert.ok(pair, 'a double collision exists among 20,000 keys');
  const [refusedKey, twin] = pair;
  assert.deepEqual(prints(salt, { key: twin }), prints(salt, { key: refusedKey }));
  const store = createMemoryStore();
  const tts = fakeSpeech(refused);
  const { gladys, app } = await makeApp({ store, tts, config: { ...CONFIG, api_key: refusedKey } });
  await gladys.fake.ttsSynthesize('Hello', 'en');
  // The salt of /data fixed to the one searched (a test only).
  app.refused = { salt, fp: prints(salt, { key: refusedKey }) };
  tts.answer = () => ({ audio: MP3 });
  await gladys.fake.configUpdated({ ...CONFIG, api_key: twin });
  assert.equal((await gladys.fake.ttsSynthesize('Hello', 'en')).success, true);
  assert.equal(tts.calls.length, 2);
});

test('after a restart, a new key sharing one print only is tried; sharing both, it waits for Test', async () => {
  const salt = '0123456789abcdef0123456789abcdef';
  const target = prints(salt, { key: KEY });
  let one;
  for (const key of candidates()) {
    const p = prints(salt, { key });
    if (key !== KEY && p[0] === target[0] && p[1] !== target[1]) {
      one = key;
      break;
    }
  }
  assert.ok(one);
  const store = createMemoryStore({ refused: { salt, fp: target } });
  const { gladys, tts } = await makeApp({ store, config: { ...CONFIG, api_key: one } });
  assert.equal((await gladys.fake.ttsSynthesize('Hello', 'en')).success, true);
  assert.equal(tts.calls.length, 1);
  // The refused key itself stays refused after the restart.
  const again = await makeApp({ store: createMemoryStore({ refused: { salt, fp: target } }) });
  assert.equal((await again.gladys.fake.ttsSynthesize('Hello', 'en')).success, false);
  assert.equal(again.tts.calls.length, 0);
  // A print in the old one-number shape is not ours: ignored.
  const old = await makeApp({ store: createMemoryStore({ refused: { salt, fp: target[0] } }) });
  assert.equal((await old.gladys.fake.ttsSynthesize('Hello', 'en')).success, true);
});

test('brute force: the two prints point at about 1 key in 65,536, never at one key', () => {
  const salt = '0123456789abcdef0123456789abcdef';
  const target = prints(salt, { key: KEY });
  let n = 0;
  let first = 0;
  for (const key of candidates()) {
    n += 1;
    if (prints(salt, { key })[0] === target[0]) first += 1;
  }
  // About n / 256 = 69 keys fit one print: it tells nothing of the key.
  assert.ok(first > n / 256 / 2 && first < (n / 256) * 2, `${first} of ${n}`);
});

test('each refusal draws a new salt', async () => {
  const store = createMemoryStore();
  const tts = fakeSpeech(refused);
  const { gladys } = await makeApp({ store, tts });
  await gladys.fake.ttsSynthesize('Hello', 'en');
  const first = store.data.refused.salt;
  await gladys.fake.action('test_voice', {});
  assert.equal(tts.calls.length, 2);
  assert.notEqual(store.data.refused.salt, first);
});

test('a 403 is not a refusal of the key and does not pause', async () => {
  const tts = fakeSpeech(() => {
    throw new SpeechError('denied', { status: 403, code: 'HTTP 403' });
  });
  const { gladys } = await makeApp({ tts });
  const ack = await gladys.fake.ttsSynthesize('Hello', 'en');
  assert.match(ack.error, /Inworld denied the synthesis \(HTTP 403\)/);
  assert.match(lastStatus(gladys)[1], /not taken as refused/);
  const again = await gladys.fake.ttsSynthesize('Hello 2', 'en');
  assert.match(again.error, /HTTP 403/);
  tts.answer = () => ({ audio: MP3 });
  assert.equal((await gladys.fake.ttsSynthesize('Hello', 'en')).success, true);
  assert.equal(tts.calls.length, 3);
  assert.equal(lastStatus(gladys)[0], true);
});

test('no credit (402): a pause on every path, said as such, kept across a restart, counted', async () => {
  const store = createMemoryStore();
  const tts = fakeSpeech(() => {
    throw new SpeechError('no_credit', { status: 402, code: 'HTTP 402' });
  });
  const clock = testClock({ start: START });
  const first = await makeApp({ store, tts, clock });
  const ack = await first.gladys.fake.ttsSynthesize('Hello', 'en');
  assert.match(ack.error, /cannot pay \(HTTP 402\).*before 10:01 \(UTC\)/);
  assert.match(lastStatus(first.gladys)[1], /cannot pay/);
  assert.equal(first.app.used(), 5, 'not documented as unbilled: stays counted');
  const tested = await first.gladys.fake.action('test_voice', {});
  assert.equal(tested.success, false);
  assert.equal(tts.calls.length, 1);
  assert.equal(store.data.pause.credit, true);
  await first.app.stop();
  const second = await makeApp({ store, tts, clock });
  assert.match(lastStatus(second.gladys)[1], /cannot pay/);
  await clock.advance(MINUTE + SECOND);
  tts.answer = () => ({ audio: MP3 });
  assert.equal((await second.gladys.fake.ttsSynthesize('Hello', 'en')).success, true);
  assert.equal(store.data.pause, null);
});

test('throttled: a pause of 60 s doubled up to 1 h on every path, Retry-After up to 6 h', async () => {
  const store = createMemoryStore();
  const tts = fakeSpeech(throttled());
  const { gladys, clock, app } = await makeApp({ store, tts });
  let ack = await gladys.fake.ttsSynthesize('Hello', 'en');
  assert.match(ack.error, /no request before 10:01 \(UTC\)/);
  assert.equal(lastStatus(gladys)[0], false);
  // During the pause: nothing sent, the Test button included.
  await clock.advance(59 * SECOND);
  await gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal((await gladys.fake.action('test_voice', {})).success, false);
  assert.equal(tts.calls.length, 1);
  await clock.advance(2 * SECOND);
  await gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal(tts.calls.length, 2);
  assert.equal(app.pauseStep, 2 * MINUTE);
  // Doubling stops at 1 h.
  for (let i = 0; i < 8; i += 1) {
    await clock.advance(HOUR + SECOND);
    await gladys.fake.ttsSynthesize('Hello', 'en');
  }
  assert.equal(app.pauseStep, HOUR);
  // A Retry-After longer than the step is honored, never beyond 6 h.
  tts.answer = throttled(30 * HOUR);
  await clock.advance(HOUR + SECOND);
  await gladys.fake.ttsSynthesize('Hello', 'en');
  const calls = tts.calls.length;
  await clock.advance(6 * HOUR - MINUTE);
  await gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal(tts.calls.length, calls);
  // Kept in /data (wall time and step).
  assert.ok(store.data.pause.until > clock.now());
  assert.equal(store.data.pause.step, HOUR);
  assert.equal(store.data.pause.credit, false);
  await clock.advance(2 * MINUTE);
  tts.answer = () => ({ audio: MP3 });
  ack = await gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal(ack.success, true);
  assert.equal(app.pauseStep, 0, 'a success resets the step');
  assert.equal(store.data.pause, null);
});

test('a server error pauses too; the pause survives a restart; a far future date is invalid', async () => {
  const store = createMemoryStore();
  const tts = fakeSpeech(() => {
    throw new SpeechError('unavailable', { status: 503, code: 'HTTP 503' });
  });
  const clock = testClock({ start: START });
  const first = await makeApp({ store, tts, clock });
  await first.gladys.fake.ttsSynthesize('Hello', 'en');
  await first.app.stop();
  await clock.advance(30 * SECOND);
  const second = await makeApp({ store, tts, clock });
  await second.gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal(tts.calls.length, 1, 'still paused after the restart');
  await clock.advance(31 * SECOND);
  await second.gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal(tts.calls.length, 2);
  await second.app.stop();

  const far = createMemoryStore({ pause: { until: clock.now() + 7 * HOUR, step: 60_000 } });
  const third = await makeApp({ store: far, tts: fakeSpeech(), clock });
  assert.equal((await third.gladys.fake.ttsSynthesize('Hello', 'en')).success, true);
});

test('the 24 h limit: counted before sending, kept on any answer that may have been billed', async () => {
  const store = createMemoryStore();
  const tts = fakeSpeech();
  const { gladys, clock, app } = await makeApp({ store, tts, config: LIMITED });
  let seenBefore;
  tts.answer = () => {
    seenBefore = sum(store.data.usage);
    return { audio: MP3 };
  };
  await gladys.fake.ttsSynthesize('x'.repeat(400), 'en');
  assert.equal(seenBefore, 400, 'saved before the request left');
  tts.answer = () => ({ audio: MP3 });
  await gladys.fake.ttsSynthesize('y'.repeat(300), 'en');
  assert.equal(app.used(), 700);
  // A 400 answer is not documented as unbilled: kept.
  tts.answer = () => {
    throw new SpeechError('invalid', { status: 400, code: 'HTTP 400', detail: 'HTTP 400' });
  };
  const invalid = await gladys.fake.ttsSynthesize('z'.repeat(50), 'en');
  assert.match(invalid.error, /Inworld refused the request \(HTTP 400\)/);
  assert.equal(app.used(), 750);
  // A timeout may have been billed: kept.
  tts.answer = hangUntilAbort;
  const pending = gladys.fake.ttsSynthesize('w'.repeat(150), 'en');
  await settle();
  assert.equal(tts.calls.length, 4);
  await clock.advance(26 * SECOND);
  assert.match((await pending).error, /did not answer in time/);
  assert.equal(app.used(), 900);
  // Over the limit: refused before sending.
  tts.answer = () => ({ audio: MP3 });
  const calls = tts.calls.length;
  const over = await gladys.fake.ttsSynthesize('v'.repeat(101), 'fr');
  assert.match(over.error, /limite de 1000 caractères en 24 heures est atteinte \(900 envoyés/);
  assert.equal(tts.calls.length, calls);
  assert.equal((await gladys.fake.ttsSynthesize('v'.repeat(100), 'en')).success, true);
  assert.match(lastStatus(gladys)[1], /limit of 1000 characters in 24 hours/);
  assert.equal(sum(store.data.usage), 1000);
  // Sliding: still refused just before 24 h after the last send, free after.
  await clock.advance(24 * HOUR - MINUTE);
  assert.equal((await gladys.fake.ttsSynthesize('u'.repeat(10), 'en')).success, false);
  await clock.advance(2 * MINUTE);
  assert.equal((await gladys.fake.ttsSynthesize('u'.repeat(500), 'en')).success, true);
  assert.equal(store.data.usage.length, 1);
  assert.equal(sum(store.data.usage), 500);
});

test('the window slides: each send leaves it 24 h after it was counted, never earlier', async () => {
  const { gladys, clock, app } = await makeApp({ config: LIMITED });
  await gladys.fake.ttsSynthesize('a'.repeat(400), 'en');
  await clock.advance(5 * MINUTE);
  await gladys.fake.ttsSynthesize('b'.repeat(100), 'en'); // joins the first entry, moves it
  await clock.advance(HOUR);
  await gladys.fake.ttsSynthesize('c'.repeat(300), 'en'); // its own entry
  assert.equal(app.usage.length, 2);
  // 24 h after the first send: the joined entry (moved 5 min later) still counts.
  await clock.advance(23 * HOUR - MINUTE);
  assert.equal(app.used(), 800);
  await clock.advance(2 * MINUTE);
  assert.equal(app.used(), 300);
  await clock.advance(HOUR);
  assert.equal(app.used(), 0);
});

test('Inworld processing more characters than sent: the difference is counted; fewer: never less', async () => {
  const tts = fakeSpeech((call) => ({ audio: MP3, characters: call.text.length + 40 }));
  const { gladys, app } = await makeApp({ tts, config: LIMITED });
  await gladys.fake.ttsSynthesize('x'.repeat(100), 'en');
  assert.equal(app.used(), 140);
  tts.answer = () => ({ audio: MP3, characters: 1 });
  await gladys.fake.ttsSynthesize('y'.repeat(100), 'en');
  assert.equal(app.used(), 240);
  tts.answer = () => ({ audio: MP3 });
  await gladys.fake.ttsSynthesize('z'.repeat(100), 'en');
  assert.equal(app.used(), 340);
});

test('the limit counts UTF-16 code units, as Inworld bills them', async () => {
  const { gladys, app, tts } = await makeApp({ config: LIMITED });
  await gladys.fake.ttsSynthesize('Lumière allumée', 'fr');
  assert.equal(app.used(), 15);
  await gladys.fake.ttsSynthesize('客厅灯已打开', 'en');
  assert.equal(app.used(), 21);
  await gladys.fake.ttsSynthesize('Salut 😀', 'fr');
  assert.equal(app.used(), 29, 'an emoji counts 2');
  for (let i = 0; i < 100; i += 1) await gladys.fake.ttsSynthesize(`Été ${i} élevé 😀`, 'fr');
  const billed = tts.calls.reduce((n, c) => n + c.text.length, 0);
  assert.equal(app.used(), billed);
  assert.ok(billed <= 1000, `${billed} billed`);
});

test('the count survives a restart; a connection never made is refunded', async () => {
  const store = createMemoryStore({ usage: [[START - HOUR, 950]] });
  const tts = fakeSpeech(() => {
    throw new SpeechError('network', { code: 'ECONNREFUSED', sent: false });
  });
  const { gladys, app } = await makeApp({
    store,
    tts,
    config: { ...CONFIG, daily_char_limit: '1000' },
  });
  assert.equal(app.used(), 950);
  const ack = await gladys.fake.ttsSynthesize('x'.repeat(40), 'en');
  assert.match(ack.error, /could not be reached/);
  assert.equal(app.used(), 950);
  assert.equal((await gladys.fake.ttsSynthesize('x'.repeat(60), 'en')).success, false);
  assert.equal(tts.calls.length, 1);
});

test('/data entries: older than 24 h dropped, ahead of the clock counted from now', async () => {
  const store = createMemoryStore({
    usage: [
      [START - 25 * HOUR, 999_000],
      [START - 23 * HOUR, 100],
      [START + 30 * 24 * HOUR, 200],
    ],
  });
  const { app, clock } = await makeApp({ store });
  assert.equal(app.used(), 300);
  assert.equal(sum(store.data.usage), 300);
  // The entry from 23 h ago leaves in 1 h; the one ahead stays a full 24 h.
  await clock.advance(HOUR + SECOND);
  assert.equal(app.used(), 200);
  await clock.advance(23 * HOUR - 2 * SECOND);
  assert.equal(app.used(), 200);
  await clock.advance(2 * SECOND);
  assert.equal(app.used(), 0);
});

test('/data entries that cannot be read never make the count start again from 0', async () => {
  const MAX = 10_000_000;
  for (const [entry, used] of [
    [['x', 5], 5], // time unreadable: counted from now
    [[START, 1.5], 2], // rounded up
    [[START, 5e12], MAX], // out of proportion: the highest limit
    [[START, -3], MAX],
    [[START, '12'], MAX],
    [[START], MAX],
    [7, MAX],
  ]) {
    const { app, logger, gladys, tts, clock } = await makeApp({
      store: createMemoryStore({ usage: [entry, [START - HOUR, 40]] }),
    });
    assert.equal(app.used(), used + 40, JSON.stringify(entry));
    assert.equal(
      logger.lines.some((l) => /usage entries unreadable/.test(l)),
      used === MAX,
      JSON.stringify(entry),
    );
    if (used === MAX) {
      assert.equal((await gladys.fake.ttsSynthesize('Hello', 'en')).success, false);
      assert.equal(tts.calls.length, 0);
      // Counted from now: 24 h, never more.
      await clock.advance(24 * HOUR);
      assert.equal(app.used(), 0);
    }
  }
  // Not a list: one entry that cannot be read.
  const odd = await makeApp({
    store: createMemoryStore({ usage: { day: '2026-11-11', used: 9 } }),
  });
  assert.equal(odd.app.used(), MAX);
});

test('more /data entries than ever written: one entry, never fewer characters', async () => {
  const usage = Array.from({ length: 300 }, (_, i) => [START - HOUR + i, 2]);
  const { app } = await makeApp({ store: createMemoryStore({ usage }) });
  assert.equal(app.usage.length, 1);
  // The first 200 are read (a foreign file is never read without bound).
  assert.equal(app.used(), 400);
});

test('2 requests in flight, 8 waiting, the next refused; a waiter gives up at the deadline', async () => {
  const releases = [];
  const tts = fakeSpeech((call) => {
    const aborted = hangUntilAbort(call);
    return Promise.race([
      aborted,
      new Promise((resolve) => releases.push(() => resolve({ audio: MP3 }))),
    ]);
  });
  const { gladys, clock } = await makeApp({ tts });
  const acks = [];
  for (let i = 0; i < 11; i += 1) acks.push(gladys.fake.ttsSynthesize(`Text ${i}`, 'en'));
  await settle();
  assert.equal(tts.calls.length, 2);
  const busy = await acks[10];
  assert.match(busy.error, /Too many announcements at once/);
  releases[0]();
  await settle();
  assert.equal(tts.calls.length, 3);
  await clock.advance(25 * SECOND);
  const results = await Promise.all(acks.slice(0, 10));
  assert.equal(results.filter((r) => r.success).length, 1);
  assert.ok(results.slice(3).every((r) => /did not answer in time/.test(r.error)));
  assert.equal(tts.calls.length, 3);
});

test('a request that hangs is aborted at 25 s, inside the 30 s of Gladys; never retried', async () => {
  const tts = fakeSpeech(hangUntilAbort);
  const { gladys, clock } = await makeApp({ tts });
  const pending = gladys.fake.ttsSynthesize('Hello', 'en');
  await clock.advance(24 * SECOND);
  assert.equal(tts.calls[0].signal.aborted, false);
  await clock.advance(1 * SECOND + 1);
  assert.equal(tts.calls[0].signal.aborted, true);
  assert.equal((await pending).success, false);
  await clock.advance(HOUR);
  assert.equal(tts.calls.length, 1, 'a request that may have left is never sent again');
});

test('getConfig failing in connected: retried 5 s, 10 s, 20 s... without end, then ready', async () => {
  const gladys = createFakeGladys({ selector: SELECTOR, config: CONFIG });
  const real = gladys.getConfig.bind(gladys);
  let calls = 0;
  const tries = [];
  const clock = testClock({ start: START });
  gladys.getConfig = async () => {
    calls += 1;
    if (calls === 1) return real();
    tries.push(clock.monotonic());
    if (calls <= 4) throw new Error('503');
    return real();
  };
  const { tts } = await makeApp({ gladys, clock, connect: true });
  assert.equal(tries.length, 1);
  assert.match(lastStatus(gladys)[1], /could not be read from Gladys yet/);
  const early = gladys.fake.ttsSynthesize('Hello', 'en');
  await clock.advance(3 * SECOND + 1);
  assert.match((await early).error, /configuration could not be read/);
  await clock.advance(2 * SECOND);
  assert.equal(tries.length, 2);
  await clock.advance(10 * SECOND);
  assert.equal(tries.length, 3);
  await clock.advance(20 * SECOND);
  assert.equal(tries.length, 4);
  assert.deepEqual(
    tries.slice(1).map((at, i) => Math.round((at - tries[i]) / 1000)),
    [5, 10, 20],
  );
  assert.deepEqual(lastStatus(gladys), [
    true,
    'Ready. The key is checked by Inworld at the first announcement or with the Test button.',
  ]);
  assert.equal((await gladys.fake.ttsSynthesize('Hello', 'en')).success, true);
  assert.equal(tts.calls.length, 1);
});

test('a reconnection reads the configuration again and republishes the status', async () => {
  const { gladys, tts } = await makeApp();
  await gladys.fake.ttsSynthesize('Hello', 'en');
  const statuses = gladys.fake.connectionStatuses.length;
  gladys.fake.config = { ...CONFIG, voice_en: VOICE_DE };
  await gladys.disconnect();
  await gladys.connect();
  await settle();
  assert.ok(gladys.fake.connectionStatuses.length > statuses);
  await gladys.fake.ttsSynthesize('Hello', 'en');
  assert.equal(tts.calls.at(-1).voice, VOICE_DE);
});

test('/data unreadable: never overwritten, read again every 10 s, one read at a time, merged', async () => {
  const store = createMemoryStore({ usage: [[START - MINUTE, 100]] });
  store.unreadable = true;
  const { gladys, clock, app } = await makeApp({ store });
  assert.equal(store.loads, 1);
  assert.match(lastStatus(gladys)[1], /character counter is not saved/);
  assert.equal((await gladys.fake.ttsSynthesize('Hello', 'en')).success, true);
  assert.equal(store.saves, 0);
  await clock.advance(10 * SECOND);
  assert.equal(store.loads, 2);
  store.unreadable = false;
  store.hang = true;
  await clock.advance(10 * SECOND);
  assert.equal(store.loads, 3);
  await clock.advance(30 * SECOND);
  assert.equal(store.loads, 3);
  assert.equal(app.storeReady, false);
  app.loadStore();
  assert.equal(store.loads, 3);
  store.hang = false;
  app.loading = null; // the hung read is abandoned (test only)
  await app.loadStore();
  assert.equal(app.used(), 105);
  assert.equal(sum(store.data.usage), 105);
});

test('a slow /data delays the first synthesis 2 s at most; a failing save blocks nothing', async () => {
  const store = createMemoryStore();
  store.hang = true;
  const { gladys, clock } = await makeApp({ store });
  const pending = gladys.fake.ttsSynthesize('Hello', 'en');
  await clock.advance(2 * SECOND + 1);
  assert.equal((await pending).success, true);

  const failing = createMemoryStore();
  failing.failSave = true;
  const second = await makeApp({ store: failing });
  assert.match(lastStatus(second.gladys)[1], /character counter is not saved/);
  assert.equal((await second.gladys.fake.ttsSynthesize('Hello', 'en')).success, true);
  assert.ok(second.logger.lines.some((l) => l.includes('/data not saved')));
});

test('/data failing never blocks a synthesis; the limit holds in memory; the status says it', async () => {
  const clock = testClock({ start: START });
  const store = createMemoryStore();
  store.failSave = true;
  const { gladys, tts, app } = await makeApp({ store, clock, config: LIMITED });
  assert.equal((await gladys.fake.ttsSynthesize('x'.repeat(600), 'en')).success, true);
  assert.match(
    lastStatus(gladys)[1],
    /character counter is not saved.*only 2 requests are allowed in 24 hours/,
  );
  const over = await gladys.fake.ttsSynthesize('y'.repeat(600), 'en');
  assert.match(over.error, /limit of 1000 characters/);
  assert.equal(tts.calls.length, 1);
  assert.equal(app.used(), 600);
  store.failSave = false;
  await gladys.fake.ttsSynthesize('z'.repeat(10), 'en');
  assert.equal(lastStatus(gladys)[0], true);
  assert.doesNotMatch(lastStatus(gladys)[1], /not saved/);
  // A write that hangs: the request leaves after 1 s, the status says it.
  const save = store.save;
  store.save = () => new Promise(() => {});
  const pending = gladys.fake.ttsSynthesize('w'.repeat(10), 'en');
  await settle();
  await clock.advance(SECOND + 1);
  assert.equal((await pending).success, true);
  // Its count unsaved too: the second of the reserve budget, now used up.
  assert.match(lastStatus(gladys)[1], /reserve budget of 2 requests/);
  store.save = save;
});

test('the count reaches /data before the request leaves (1 s at most for a stuck volume)', async () => {
  const clock = testClock({ start: START });
  const store = createMemoryStore();
  const save = store.save;
  let delay = 500;
  store.save = (next) =>
    new Promise((resolve) => clock.timers.setTimeout(() => resolve(save(next)), delay));
  const { gladys, tts } = await makeApp({ store, clock });
  const first = gladys.fake.ttsSynthesize('Hello', 'en');
  await settle();
  assert.equal(tts.calls.length, 0, 'waits for the write');
  await clock.advance(500);
  assert.equal(tts.calls.length, 1);
  assert.equal(sum(store.data.usage), 5);
  assert.equal((await first).success, true);
  delay = 3_600_000;
  const second = gladys.fake.ttsSynthesize('Hello again', 'en');
  await settle();
  await clock.advance(999);
  assert.equal(tts.calls.length, 1);
  await clock.advance(2);
  assert.equal(tts.calls.length, 2);
  assert.equal((await second).success, true);
});

test('stop while the count is being written: nothing sent, no client made, not counted', async () => {
  const store = createMemoryStore();
  const { gladys, tts, app, clock } = await makeApp({ store });
  store.save = () => new Promise(() => {});
  const pending = gladys.fake.ttsSynthesize('Hello', 'en');
  await settle();
  await app.stop();
  await clock.advance(SECOND + 1);
  const ack = await pending;
  assert.equal(ack.success, false);
  assert.equal(tts.calls.length, 0);
  assert.equal(tts.clients.length, 0);
  assert.equal(app.used(), 0);
});

test('one status per change; secrets never in logs, statuses, /data or errors', async () => {
  const store = createMemoryStore();
  const tts = fakeSpeech(() => {
    throw new SpeechError('invalid', { status: 400, code: 'HTTP 400', detail: 'HTTP 400' });
  });
  const { gladys, logger } = await makeApp({ store, tts });
  const started = gladys.fake.connectionStatuses.length;
  const ack = await gladys.fake.ttsSynthesize('Hello', 'en');
  assert.match(ack.error, /refused the request \(HTTP 400\): check the voice/);
  await gladys.fake.ttsSynthesize('Hello 2', 'en');
  tts.answer = refused;
  await gladys.fake.ttsSynthesize('Hello 3', 'en');
  tts.answer = () => ({ audio: MP3 });
  await gladys.fake.configUpdated({ ...CONFIG, api_key: KEY_2 });
  await gladys.fake.ttsSynthesize('Hello 4', 'en');
  const statuses = gladys.fake.connectionStatuses.slice(started).map((s) => JSON.stringify(s));
  for (let i = 1; i < statuses.length; i += 1) assert.notEqual(statuses[i], statuses[i - 1]);
  const everything = [...logger.lines, ...statuses, JSON.stringify(store.data), ack.error].join(
    '\n',
  );
  for (const secret of [KEY, KEY_2, 'Hello']) {
    assert.ok(!everything.includes(secret), `${secret} leaked`);
  }
});

test('the Test button: a short sentence in the chosen voice, never cached', async () => {
  const { gladys, tts } = await makeApp();
  const ack = await gladys.fake.action('test_voice', { language: 'de' });
  assert.equal(ack.success, true);
  assert.equal(tts.calls[0].voice, VOICE_DE);
  assert.equal(tts.calls[0].text, 'Hallo, hier spricht Inworld für Gladys.');
  assert.match(ack.data.message.fr, new RegExp(`voix ${VOICE_DE}, 1 Ko de MP3`));
  await gladys.fake.action('test_voice', { language: 'fr' });
  assert.equal(tts.calls[1].voice, VOICE_FR);
  assert.equal(tts.calls[1].text, 'Bonjour, ici Inworld qui parle pour Gladys.');
  await gladys.fake.action('test_voice', { language: 'fr' });
  assert.equal(tts.calls.length, 3);
});

test('the Test button respects the 24 h limit: refused, nothing sent', async () => {
  const store = createMemoryStore({ usage: [[START - MINUTE, 990]] });
  const { gladys, tts } = await makeApp({ store, config: LIMITED });
  const ack = await gladys.fake.action('test_voice', {});
  assert.equal(ack.success, false);
  assert.match(JSON.stringify(ack), /limit of 1000 characters in 24 hours is reached/);
  assert.equal(tts.calls.length, 0);
});

test('stop: waiters rejected, requests aborted, no timer left', async () => {
  const tts = fakeSpeech(hangUntilAbort);
  const store = createMemoryStore();
  store.unreadable = true;
  const { gladys, app, clock } = await makeApp({ tts, store });
  const acks = [0, 1, 2].map((i) => gladys.fake.ttsSynthesize(`T${i}`, 'en'));
  await settle();
  await app.stop();
  const results = await Promise.all(acks);
  assert.ok(results.every((r) => r.success === false));
  assert.ok(tts.calls.every((c) => c.signal.aborted));
  assert.equal(clock.pending, 0);
  const loads = store.loads;
  await clock.advance(HOUR);
  assert.equal(store.loads, loads);
});

test('a pause in a slow /data still holds the first synthesis (read awaited 2 s at most)', async () => {
  const clock = testClock({ start: START });
  const store = createMemoryStore({ pause: { until: START + 5 * MINUTE, step: MINUTE } });
  const load = store.load;
  store.load = () =>
    new Promise((resolve) => clock.timers.setTimeout(() => resolve(load()), SECOND));
  const { gladys, tts } = await makeApp({ store, clock });
  const pending = gladys.fake.ttsSynthesize('Hello', 'en');
  await settle();
  await clock.advance(SECOND + 1);
  const ack = await pending;
  assert.match(ack.error, /no request before 10:05/);
  assert.equal(tts.calls.length, 0);
});

test('one client per key: a change of key makes a new one, a change of model does not', async () => {
  const { app, tts } = await makeApp();
  const base = { ok: true, model: 'inworld-tts-2-flash', key: KEY };
  const a = app.clientFor(base);
  assert.equal(app.clientFor({ ...base, model: 'inworld-tts-2' }), a);
  const b = app.clientFor({ ...base, key: KEY_2 });
  assert.notEqual(b, a);
  assert.equal(b.options.key, KEY_2);
  assert.equal(tts.destroyed, 1);
});

test('identical requests at the same time share one Inworld request (a scene on 5 speakers)', async () => {
  const releases = [];
  const tts = fakeSpeech(
    () => new Promise((resolve) => releases.push(() => resolve({ audio: MP3 }))),
  );
  const { gladys, app } = await makeApp({ tts });
  const text = 'The door is open now';
  const acks = [0, 1, 2, 3, 4].map(() => gladys.fake.ttsSynthesize(text, 'en'));
  await settle();
  assert.equal(tts.calls.length, 1);
  releases[0]();
  const results = await Promise.all(acks);
  assert.ok(results.every((r) => r.success && r.data.audio === AUDIO));
  assert.equal(app.used(), 20);
  assert.equal(app.shared.size, 0);
  tts.answer = () => {
    throw new SpeechError('invalid', { status: 400, code: 'HTTP 400', detail: 'HTTP 400' });
  };
  const failed = await Promise.all([1, 2, 3].map(() => gladys.fake.ttsSynthesize('Other', 'en')));
  assert.ok(failed.every((r) => r.success === false && /refused the request/.test(r.error)));
  assert.equal(tts.calls.length, 2);
  assert.equal(app.shared.size, 0);
});

test('five different texts on slow answers: all five answered', async () => {
  const tts = fakeSpeech(
    (call) =>
      new Promise((resolve) => setTimeout(() => resolve({ audio: MP3 }), 20 + call.text.length)),
  );
  const { gladys } = await makeApp({ tts });
  const results = await Promise.all(
    [0, 1, 2, 3, 4].map((i) => gladys.fake.ttsSynthesize(`Speaker ${i}`, 'en')),
  );
  assert.ok(results.every((r) => r.success));
  assert.equal(tts.calls.length, 5);
});

for (const variant of ['throttled', 'refused', 'limit', 'no_credit']) {
  test(`the guard is checked again after the queue: ${variant}`, async () => {
    const releases = [];
    const tts = fakeSpeech(
      () =>
        new Promise((resolve, reject) =>
          releases.push((err) => (err ? reject(err) : resolve({ audio: MP3 }))),
        ),
    );
    const config = { ...CONFIG, daily_char_limit: 10_000 };
    const { gladys } = await makeApp({ tts, config });
    const running = [0, 1].map((i) => gladys.fake.ttsSynthesize(`${i}`.repeat(400), 'en'));
    const waiting = [2, 3, 4].map((i) => gladys.fake.ttsSynthesize(`${i}`.repeat(300), 'en'));
    await settle();
    assert.equal(tts.calls.length, 2);
    if (variant === 'throttled') {
      releases[0](new SpeechError('throttled', { status: 429, code: 'HTTP 429' }));
    } else if (variant === 'no_credit') {
      releases[0](new SpeechError('no_credit', { status: 402, code: 'HTTP 402' }));
    } else if (variant === 'refused') {
      releases[0](new SpeechError('refused', { status: 401, code: 'HTTP 401' }));
    } else {
      await gladys.fake.configUpdated({ ...CONFIG, daily_char_limit: 1000 });
      releases[0]();
    }
    await settle();
    releases[1]?.();
    await Promise.all(running);
    const results = await Promise.all(waiting);
    const expected = {
      throttled: /no request before/,
      no_credit: /cannot pay/,
      refused: /Inworld refused this API key/,
      limit: /limit of 1000 characters in 24 hours is reached/,
    }[variant];
    for (const r of results) assert.match(r.error, expected);
    assert.equal(tts.calls.length, 2, 'none of the waiting requests left');
  });
}

test('a request past the limit is refused before the queue, without taking a place in it', async () => {
  const releases = [];
  const tts = fakeSpeech(
    () => new Promise((resolve) => releases.push(() => resolve({ audio: MP3 }))),
  );
  const { gladys, app } = await makeApp({ tts, config: LIMITED });
  const running = [0, 1].map((i) => gladys.fake.ttsSynthesize(`${i}`.repeat(100), 'en'));
  await settle();
  const over = gladys.fake.ttsSynthesize('z'.repeat(900), 'en');
  await settle();
  assert.equal(app.waiting.length, 0, 'never queued');
  assert.match((await over).error, /limit of 1000 characters in 24 hours is reached/);
  releases.forEach((r) => r());
  await Promise.all(running);
  assert.equal(tts.calls.length, 2);
});

test('a voice changed while a request waits in the queue: sent and cached with the new one', async () => {
  const releases = [];
  const tts = fakeSpeech(
    () => new Promise((resolve) => releases.push(() => resolve({ audio: MP3 }))),
  );
  const { gladys } = await makeApp({ tts });
  const running = [0, 1].map((i) => gladys.fake.ttsSynthesize(`${i}`.repeat(10), 'en'));
  const waiting = gladys.fake.ttsSynthesize('w'.repeat(10), 'en');
  await settle();
  await gladys.fake.configUpdated({ ...CONFIG, voice_en: VOICE_DE });
  releases[0]();
  await settle();
  assert.equal(tts.calls.length, 3);
  assert.equal(tts.calls[2].voice, VOICE_DE);
  releases[1]();
  releases[2]();
  await Promise.all([...running, waiting]);
  await gladys.fake.ttsSynthesize('w'.repeat(10), 'en');
  assert.equal(tts.calls.length, 3);
});

test('a cut connection stays counted (maybe billed), never sent again', async () => {
  const tts = fakeSpeech(() => {
    throw new SpeechError('network', { code: 'ECONNRESET', sent: true });
  });
  const { gladys, app, clock } = await makeApp({ tts });
  const cut = await gladys.fake.ttsSynthesize('Hello', 'en');
  assert.match(cut.error, /connection was cut/);
  assert.equal(app.used(), 5);
  await clock.advance(HOUR);
  assert.equal(tts.calls.length, 1);
});

const LONG = 'x'.repeat(900);

test('/data never read or never written: 2 requests in 24 h at most, the status says so', async () => {
  // Never read: unreadable after a limit was reached.
  const clock = testClock({ start: START });
  const store = createMemoryStore({ usage: [[START - HOUR, 20_000]] });
  store.unreadable = true;
  const { gladys, tts } = await makeApp({ store, clock });
  assert.match(lastStatus(gladys)[1], /only 2 requests are allowed in 24 hours/);
  assert.equal((await gladys.fake.ttsSynthesize('a', 'en')).success, true);
  assert.equal((await gladys.fake.ttsSynthesize('b', 'en')).success, true);
  const refusedAck = await gladys.fake.ttsSynthesize('c', 'en');
  assert.equal(refusedAck.success, false);
  assert.match(JSON.stringify(refusedAck), /reserve budget of 2 requests in 24 hours/);
  assert.match(lastStatus(gladys)[1], /reserve budget of 2 requests/);
  assert.equal(tts.calls.length, 2);
  // The Test button too.
  assert.equal((await gladys.fake.action('test_voice', {})).success, false);
  assert.equal(tts.calls.length, 2);
  // 24 h later (still unreadable), two more.
  await clock.advance(24 * HOUR - MINUTE);
  assert.equal((await gladys.fake.ttsSynthesize('d', 'en')).success, false);
  await clock.advance(2 * MINUTE);
  assert.equal((await gladys.fake.ttsSynthesize('e', 'en')).success, true);

  // Written nowhere: every send counted in memory, the reserve budget applies.
  const ro = createMemoryStore();
  ro.failSave = true;
  const second = await makeApp({ store: ro });
  assert.equal((await second.gladys.fake.ttsSynthesize(`a${LONG}`, 'en')).success, true);
  assert.equal((await second.gladys.fake.ttsSynthesize(`b${LONG}`, 'en')).success, true);
  assert.equal((await second.gladys.fake.ttsSynthesize(`c${LONG}`, 'en')).success, false);
  assert.equal(second.tts.calls.length, 2);
  // The volume comes back: the next try (refused) writes again and lifts the reserve budget.
  ro.failSave = false;
  assert.equal((await second.gladys.fake.ttsSynthesize(`d${LONG}`, 'en')).success, false);
  await settle();
  assert.equal(second.app.persisted, true);
  assert.equal((await second.gladys.fake.ttsSynthesize(`e${LONG}`, 'en')).success, true);
  assert.equal(sum(ro.data.usage), 3 * 901, 'what was sent while degraded is written too');

  // A /data really empty (first start) keeps the normal limit.
  const empty = await makeApp({ store: createMemoryStore() });
  for (const c of 'abcde') {
    assert.equal((await empty.gladys.fake.ttsSynthesize(`${c}${LONG}`, 'en')).success, true);
  }
});

test('limit reached, /data file made unreadable (chmod 000), restart: refused past the reserve budget', async (t) => {
  if (process.getuid?.() === 0) {
    t.skip('root reads a file in mode 0000');
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'inworld-tts-fallback-'));
  t.after(async () => {
    await chmod(join(dir, 'inworld-tts.json'), 0o600).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });
  const config = { ...CONFIG, daily_char_limit: 3000 };
  const first = await makeApp({ store: new FileStore({ dir }), config });
  for (const c of 'abc') {
    assert.equal((await first.gladys.fake.ttsSynthesize(`${c}${LONG}`, 'en')).success, true);
  }
  assert.equal((await first.gladys.fake.ttsSynthesize(`d${LONG}`, 'en')).success, false);
  await first.app.stop();
  await chmod(join(dir, 'inworld-tts.json'), 0o000);
  const second = await makeApp({ store: new FileStore({ dir }), config });
  assert.equal((await second.gladys.fake.ttsSynthesize(`e${LONG}`, 'en')).success, true);
  assert.equal((await second.gladys.fake.ttsSynthesize(`f${LONG}`, 'en')).success, true);
  const ack = await second.gladys.fake.ttsSynthesize(`g${LONG}`, 'en');
  assert.equal(ack.success, false);
  assert.match(JSON.stringify(ack), /reserve budget/);
  assert.equal(second.tts.calls.length, 2);
});

test('the language is part of the cache key', async () => {
  const { gladys, tts } = await makeApp({ config: { api_key: KEY } });
  await gladys.fake.ttsSynthesize('Hello', 'fr');
  await gladys.fake.ttsSynthesize('Hello', 'en');
  await gladys.fake.ttsSynthesize('Hello', 'fr');
  assert.deepEqual(
    tts.calls.map((c) => c.locale),
    ['fr-FR', 'en-US'],
  );
});

test('only a request never sent is given back, even when a later send joined its entry; a 429 stays counted', async () => {
  const clock = testClock({ start: START });
  let n = 0;
  const tts = fakeSpeech(async () => {
    n += 1;
    if (n === 1) {
      await new Promise((resolve) => clock.timers.setTimeout(resolve, 20 * SECOND));
      throw new SpeechError('network', { code: 'ENOTFOUND', sent: false });
    }
    return { audio: MP3 };
  });
  const { gladys, app } = await makeApp({ tts, clock });
  const first = gladys.fake.ttsSynthesize('Hello', 'en');
  await settle();
  await clock.advance(5 * SECOND);
  assert.equal((await gladys.fake.ttsSynthesize('Other', 'en')).success, true);
  assert.equal(app.used(), 10);
  await clock.advance(15 * SECOND);
  assert.equal((await first).success, false);
  assert.equal(app.used(), 5);
  tts.answer = throttled();
  await gladys.fake.ttsSynthesize('Third', 'en');
  assert.equal(app.used(), 10, 'a 429 may have been processed: counted, never sent again');
  await clock.advance(HOUR);
  assert.equal(tts.calls.length, 3);
});

test('processedCharactersCount out of proportion: ignored with a warning (no text), kept across a restart', async () => {
  const clock = testClock({ start: START });
  const store = createMemoryStore();
  const config = { ...CONFIG, max_text_chars: 2000, daily_char_limit: 100_000 };
  const tts = fakeSpeech();
  const { gladys, app, logger } = await makeApp({ store, tts, clock, config });
  let expected = 0;
  for (const [text, reported, counted] of [
    ['Hello', 5e12, 5],
    ['Hellp', 2 ** 50, 5],
    ['Hellq', 3_000_000, 5],
    ['Hellr', 21, 5], // more than 4 times the text
    ['Hells', 20, 20], // 4 times the text: plausible
    ['a'.repeat(2000), 2001, 2000], // past the bound of one request
    ['b'.repeat(2000), 2000, 2000],
    ['c'.repeat(500), 2000, 2000],
  ]) {
    tts.answer = () => ({ audio: MP3, characters: reported });
    assert.equal((await gladys.fake.ttsSynthesize(text, 'en')).success, true, text);
    expected += counted;
    assert.equal(app.used(), expected, `${text.slice(0, 5)} ${reported}`);
  }
  const warnings = logger.lines.filter((l) => /ignored/.test(l));
  assert.equal(warnings.length, 5);
  assert.ok(
    warnings.every((l) => !/Hell|aaaa/.test(l)),
    'never the text',
  );
  await settle();
  assert.equal(sum(store.data.usage), expected);
  await app.stop();
  // Restart: the same count, nothing lost, nothing locked.
  const again = await makeApp({ store, clock, config });
  assert.equal(again.app.used(), expected);
  assert.equal((await again.gladys.fake.ttsSynthesize('Next', 'en')).success, true);
});

test('reserve budget: 5 different announcements at once never send more than 2 unsaved in all', async () => {
  const clock = testClock({ start: START });
  const store = createMemoryStore();
  store.failSave = true;
  const tts = fakeSpeech();
  const { gladys } = await makeApp({ store, tts, clock });
  assert.equal((await gladys.fake.ttsSynthesize('aaa', 'en')).success, true);
  tts.answer = () =>
    new Promise((resolve) => clock.timers.setTimeout(() => resolve({ audio: MP3 }), 3 * SECOND));
  const pending = ['b', 'c', 'd', 'e', 'f'].map((c) => gladys.fake.ttsSynthesize(c, 'en'));
  await settle();
  // Far past every answer (a mutant that lets more leave fails, never hangs).
  await clock.advance(30 * SECOND);
  const results = await Promise.all(pending);
  assert.equal(tts.calls.length, 2);
  assert.equal(results.filter((r) => r.success).length, 1);
  assert.ok(results.filter((r) => !r.success).every((r) => /reserve budget/.test(r.error)));
});

test('reserve budget: a send whose count was saved after all gives its place back', async () => {
  const store = createMemoryStore();
  store.failSave = true;
  const { gladys, tts, app } = await makeApp({ store });
  assert.equal((await gladys.fake.ttsSynthesize('a', 'en')).success, true); // 1 unsaved
  store.failSave = false;
  assert.equal((await gladys.fake.ttsSynthesize('b', 'en')).success, true); // saved
  assert.equal(app.unsavedSends(), 1);
  store.failSave = true;
  assert.equal((await gladys.fake.ttsSynthesize('c', 'en')).success, true); // 2 unsaved
  assert.equal((await gladys.fake.ttsSynthesize('d', 'en')).success, false);
  assert.equal(tts.calls.length, 3);
});

test('reserve budget: a send stopped while its count was written gives its place back', async () => {
  const store = createMemoryStore();
  store.failSave = true;
  const { gladys, app, clock } = await makeApp({ store });
  store.save = () => new Promise(() => {});
  const pending = gladys.fake.ttsSynthesize('Hello', 'en');
  await settle();
  assert.equal(app.unsavedSends(), 1, 'its place taken before the write');
  const stopping = app.stop();
  await clock.advance(SECOND + 1);
  await stopping;
  assert.equal((await pending).success, false);
  assert.equal(app.unsavedSends(), 0);
});

test('stop never hangs on a write of /data that hangs (1 s at most)', async () => {
  const store = createMemoryStore();
  const { app, clock } = await makeApp({ store });
  store.flush = () => new Promise(() => {});
  let done = false;
  app.stop().then(() => (done = true));
  await settle();
  assert.equal(done, false);
  await clock.advance(SECOND + 1);
  await settle();
  assert.equal(done, true);
});

test('a 24 h limit shorter than the text bound: the text cut to the limit, never refused with 0 sent', async () => {
  const config = { ...CONFIG, max_text_chars: 800, daily_char_limit: 500 };
  const { gladys, tts, app, logger } = await makeApp({ config });
  const ack = await gladys.fake.ttsSynthesize('x'.repeat(800), 'en');
  assert.equal(ack.success, true);
  assert.equal(tts.calls[0].text.length, 500);
  assert.equal(app.used(), 500);
  assert.ok(logger.lines.some((l) => /text cut to 500 characters \(limit 500\)/.test(l)));
  const over = await gladys.fake.ttsSynthesize('y', 'en');
  assert.match(over.error, /limit of 500 characters in 24 hours is reached \(500 sent/);
});
