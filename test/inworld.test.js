// -----------------------------------------------------------------------------
// src/inworld.js with Node's real fetch against a local HTTP server playing the
// Inworld REST API (POST /tts/v1/voice, after docs.inworld.ai): the request
// sent, the error classes, the bounds on the answer, no redirect followed, no
// retry.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  SpeechError,
  buildBody,
  classifyNetwork,
  classifyStatus,
  createSpeech,
  looksLikeMp3,
  readAnswer,
} from '../src/inworld.js';
import { ENDPOINT, MAX_AUDIO_BYTES } from '../src/constants.js';
import { KEY, VOICE_FR } from './helpers/app.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** A Inworld on 127.0.0.1: `handler(req, body, res)`; `requests` records each one. */
async function fakeInworldServer(handler) {
  const srv = { requests: [], sockets: new Set() };
  srv.server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      srv.requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, body, res);
    });
  });
  srv.server.on('connection', (s) => {
    srv.sockets.add(s);
    s.on('close', () => srv.sockets.delete(s));
  });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  srv.url = `http://127.0.0.1:${srv.server.address().port}/tts/v1/voice`;
  srv.close = () => {
    for (const s of srv.sockets) s.destroy();
    return new Promise((resolve) => srv.server.close(resolve));
  };
  return srv;
}

const clientFor = (srv) =>
  createSpeech({ key: KEY, endpoint: srv.url, userAgent: `gladys-inworld-tts/${pkg.version}` });

const request = (signal = AbortSignal.timeout(10_000)) => ({
  text: 'Bonjour',
  voice: VOICE_FR,
  model: 'inworld-tts-2-flash',
  speed: '1',
  locale: 'fr-FR',
  signal,
});

/** A 200 answer as documented: the clip in Base64, the usage. */
const answer = (audio = Buffer.from('ID3-audio'), characters = 7) =>
  JSON.stringify({
    audioContent: Buffer.from(audio).toString('base64'),
    usage: { processedCharactersCount: characters, modelId: 'inworld-tts-2-flash' },
  });
const ok = (res, body = answer(), type = 'application/json') => {
  res.writeHead(200, type === null ? {} : { 'content-type': type });
  res.end(body);
};

test('the endpoint is the official one', () => {
  assert.equal(ENDPOINT, 'https://api.inworld.ai/tts/v1/voice');
});

test('one POST with the Basic key, JSON and the user agent; the MP3 and the characters back', async (t) => {
  const srv = await fakeInworldServer((req, body, res) => ok(res));
  t.after(() => srv.close());
  const out = await clientFor(srv).synthesize(request());
  assert.equal(out.audio.toString(), 'ID3-audio');
  assert.equal(out.characters, 7);
  const [req] = srv.requests;
  assert.equal(req.method, 'POST');
  assert.equal(req.url, '/tts/v1/voice');
  assert.deepEqual(JSON.parse(req.body), {
    text: 'Bonjour',
    voiceId: VOICE_FR,
    modelId: 'inworld-tts-2-flash',
    audioConfig: { audioEncoding: 'MP3', bitRate: 128_000 },
    language: 'fr-FR',
  });
  assert.equal(req.headers.authorization, `Basic ${KEY}`);
  assert.equal(req.headers['content-type'], 'application/json');
  assert.equal(req.headers.accept, 'application/json');
  assert.equal(req.headers['user-agent'], `gladys-inworld-tts/${pkg.version}`);
});

test('the body: speakingRate only for a speed other than 1, no language when none', () => {
  const plain = buildBody({ text: 'Hi', voice: 'Ashley', model: 'inworld-tts-2', speed: '1' });
  assert.equal('speakingRate' in plain.audioConfig, false);
  assert.equal('language' in plain, false);
  assert.equal(
    buildBody({ text: 'Hi', voice: 'Ashley', model: 'm', speed: '1.25' }).audioConfig.speakingRate,
    1.25,
  );
  assert.equal(
    buildBody({ text: 'Hi', voice: 'Ashley', model: 'm', speed: '0.8' }).audioConfig.speakingRate,
    0.8,
  );
});

test('readAnswer: strict Base64, an MP3, a whole number of characters or none', () => {
  const mp3 = Buffer.from('ID3abc');
  assert.deepEqual(readAnswer(Buffer.from(answer(mp3, 12))), { audio: mp3, characters: 12 });
  const noUsage = JSON.stringify({ audioContent: mp3.toString('base64') });
  assert.equal(readAnswer(Buffer.from(noUsage)).characters, undefined);
  for (const n of [-1, 1.5, '12', null, 2 ** 60]) {
    const body = JSON.stringify({
      audioContent: mp3.toString('base64'),
      usage: { processedCharactersCount: n },
    });
    assert.equal(readAnswer(Buffer.from(body)).characters, undefined, String(n));
  }
  const kind = (body) => {
    try {
      readAnswer(Buffer.from(body));
      return 'ok';
    } catch (err) {
      assert.ok(err instanceof SpeechError);
      return `${err.kind}/${err.code}`;
    }
  };
  assert.equal(kind('not json'), 'bad_answer/not_json');
  assert.equal(kind('{}'), 'bad_answer/empty');
  assert.equal(kind('{"audioContent":""}'), 'bad_answer/empty');
  assert.equal(kind('{"audioContent":"SUQz!!=="}'), 'bad_answer/not_base64');
  assert.equal(kind('{"audioContent":"SUQzY"}'), 'bad_answer/not_base64');
  assert.equal(
    kind(JSON.stringify({ audioContent: Buffer.from('RIFF....WAVE').toString('base64') })),
    'bad_answer/not_mp3',
  );
  const big = Buffer.alloc(MAX_AUDIO_BYTES + 3, 0xff);
  assert.equal(
    kind(JSON.stringify({ audioContent: big.toString('base64') })),
    'too_large/too_large',
  );
});

test('looksLikeMp3: an ID3 tag or a frame sync', () => {
  assert.ok(looksLikeMp3(Buffer.from('ID3x')));
  assert.ok(looksLikeMp3(Buffer.from([0xff, 0xfb, 0x90, 0x00])));
  assert.ok(!looksLikeMp3(Buffer.from('{"a":1}')));
  assert.ok(!looksLikeMp3(Buffer.from([0xff])));
  assert.ok(!looksLikeMp3(Buffer.from([0xff, 0x1f, 0x00])));
});

test('the HTTP statuses, classified; only a 401 is a refusal (402 is no credit); the body never shown', async (t) => {
  const answers = [
    [401, 'refused'],
    [402, 'no_credit'],
    [403, 'denied'],
    [422, 'invalid'],
    [429, 'throttled'],
    [500, 'unavailable'],
    [502, 'unavailable'],
    [503, 'unavailable'],
    [400, 'invalid'],
    [415, 'invalid'],
    [404, 'invalid'],
  ];
  let i = 0;
  const srv = await fakeInworldServer((req, body, res) => {
    const [status] = answers[i];
    res.writeHead(status, {
      'content-type': 'text/plain',
      ...(status === 429 ? { 'retry-after': '120' } : {}),
      ...(status === 503 ? { 'retry-after': 'soon' } : {}),
    });
    // Inworld may quote the request: never shown.
    res.end(`{"code":3,"message":"Bad: Bonjour ${KEY}\r\nX: y"}`);
  });
  t.after(() => srv.close());
  const speech = clientFor(srv);
  for (; i < answers.length; i += 1) {
    const [status, kind] = answers[i];
    const err = await speech.synthesize(request()).then(
      () => assert.fail('resolved'),
      (e) => e,
    );
    assert.ok(err instanceof SpeechError, String(status));
    assert.equal(err.kind, kind, String(status));
    assert.equal(err.status, status);
    if (status === 429) assert.equal(err.retryAfterMs, 120_000);
    if (status === 503) assert.equal(err.retryAfterMs, undefined);
    const shown = `${err.message} ${err.detail ?? ''} ${err.code ?? ''}`;
    assert.ok(!shown.includes('Bonjour') && !shown.includes(KEY), shown);
  }
  // No retry: one request per call (a retry may be billed twice).
  assert.equal(srv.requests.length, answers.length);
});

test('a redirect is never followed (the Authorization header would go with it)', async (t) => {
  const other = await fakeInworldServer((req, body, res) => ok(res));
  t.after(() => other.close());
  const srv = await fakeInworldServer((req, body, res) => {
    res.writeHead(307, { location: other.url.replace('127.0.0.1', 'localhost') });
    res.end();
  });
  t.after(() => srv.close());
  const err = await clientFor(srv)
    .synthesize(request())
    .catch((e) => e);
  assert.equal(err.kind, 'bad_answer');
  assert.equal(other.requests.length, 0);
});

test('an answer too large is cut before 7 MB; not JSON, not MP3 or empty is refused, and counted as sent', async (t) => {
  let mode = 'huge';
  const srv = await fakeInworldServer((req, body, res) => {
    if (mode === 'declared') {
      // 64 MB announced, a few bytes sent, then silence: refused on the header,
      // without waiting for a body that never comes.
      res.writeHead(200, {
        'content-type': 'application/json',
        'content-length': String(64 * 1024 * 1024),
      });
      res.write('{"audioContent":"');
    } else if (mode === 'huge') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"audioContent":"');
      const chunk = Buffer.alloc(256 * 1024, 65);
      let sent = 0;
      const pump = () => {
        while (sent < 64 * 1024 * 1024) {
          sent += chunk.length;
          if (!res.write(chunk)) return res.once('drain', pump);
        }
        res.end('"}');
      };
      res.on('close', () => (srv.sentBeforeClose = sent));
      pump();
    } else if (mode === 'audio') {
      ok(res, 'ID3-raw-bytes', 'audio/mpeg');
    } else if (mode === 'notmp3') {
      ok(res, answer(Buffer.from('{"a":1}')));
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end();
    }
  });
  t.after(() => srv.close());
  const speech = clientFor(srv);
  let err = await speech.synthesize(request()).catch((e) => e);
  assert.equal(err.kind, 'too_large');
  // Billed by Inworld: no status, so the app keeps it counted.
  assert.equal(err.status, undefined);
  // The read stopped: the server never wrote the 64 MB.
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok((srv.sentBeforeClose ?? 0) < 32 * 1024 * 1024, `${srv.sentBeforeClose}`);
  mode = 'declared';
  err = await speech.synthesize(request(AbortSignal.timeout(2000))).catch((e) => e);
  assert.equal(err.kind, 'too_large');
  mode = 'audio';
  err = await speech.synthesize(request()).catch((e) => e);
  assert.equal(err.kind, 'bad_answer');
  assert.equal(err.code, 'content_type');
  assert.equal(err.status, undefined);
  mode = 'notmp3';
  err = await speech.synthesize(request()).catch((e) => e);
  assert.equal(err.code, 'not_mp3');
  mode = 'empty';
  err = await speech.synthesize(request()).catch((e) => e);
  assert.equal(err.kind, 'bad_answer');
});

test('a silent Inworld is aborted by the signal; a refused connection was never sent', async (t) => {
  const srv = await fakeInworldServer(() => {}); // never answers
  t.after(() => srv.close());
  const started = performance.now();
  const err = await clientFor(srv)
    .synthesize(request(AbortSignal.timeout(300)))
    .catch((e) => e);
  assert.equal(err.kind, 'timeout');
  assert.ok(performance.now() - started < 5000);

  // A body that stalls after the headers is cut too.
  const stall = await fakeInworldServer((req, body, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"audioContent":"SUQz');
  });
  t.after(() => stall.close());
  const cut = await clientFor(stall)
    .synthesize(request(AbortSignal.timeout(300)))
    .catch((e) => e);
  assert.equal(cut.kind, 'timeout');

  const closed = await fakeInworldServer(() => {});
  await closed.close();
  const net = await clientFor(closed)
    .synthesize(request())
    .catch((e) => e);
  assert.equal(net.kind, 'network');
  assert.equal(net.code, 'ECONNREFUSED');
  assert.equal(net.sent, false);
});

test('a connection cut after the request is sent: one request, network, sent', async (t) => {
  const srv = await fakeInworldServer((req) => req.socket.destroy());
  t.after(() => srv.close());
  const err = await clientFor(srv)
    .synthesize(request())
    .catch((e) => e);
  assert.equal(err.kind, 'network');
  assert.equal(err.sent, true);
  assert.equal(srv.requests.length, 1);
});

test('classify: unknown codes kept out, not-sent codes recognised', () => {
  const odd = classifyNetwork(
    Object.assign(new TypeError('fetch failed'), { cause: { code: 'x\r\ny' } }),
  );
  assert.equal(odd.code, 'network');
  assert.equal(odd.sent, true);
  const dns = classifyNetwork(
    Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }),
  );
  assert.equal(dns.sent, false);
  const aborted = classifyNetwork(new Error('x'), AbortSignal.abort());
  assert.equal(aborted.kind, 'timeout');
  assert.equal(classifyStatus(302).kind, 'bad_answer');
  assert.equal(classifyStatus(0).kind, 'bad_answer');
  assert.equal(classifyStatus(0).code, 'redirect');
  assert.equal(classifyStatus(200, undefined, 'opaqueredirect').kind, 'bad_answer');
  assert.equal(classifyStatus(401).detail, undefined);
});

test('the body of an error answer is never read: an endless 400 is dropped at once', async (t) => {
  let closed = false;
  const srv = await fakeInworldServer((req, body, res) => {
    res.writeHead(400, { 'content-type': 'text/plain' });
    const chunk = Buffer.alloc(64 * 1024, 65);
    const timer = setInterval(() => res.write(chunk), 5);
    res.on('close', () => {
      closed = true;
      clearInterval(timer);
    });
  });
  t.after(() => srv.close());
  const started = performance.now();
  const err = await clientFor(srv)
    .synthesize(request(AbortSignal.timeout(3000)))
    .catch((e) => e);
  assert.equal(err.kind, 'invalid');
  assert.ok(performance.now() - started < 1500);
  const until = performance.now() + 2000;
  while (!closed && performance.now() < until) await new Promise((r) => setTimeout(r, 20));
  assert.ok(closed, 'the server saw the answer dropped');
});

test('a JSON answer with or without a charset, or with no content type, is read; HTML is not', async (t) => {
  let type = 'application/json; charset=utf-8';
  const srv = await fakeInworldServer((req, body, res) => ok(res, answer(), type));
  t.after(() => srv.close());
  const speech = clientFor(srv);
  for (type of ['application/json; charset=utf-8', 'Application/JSON', null]) {
    assert.equal((await speech.synthesize(request())).audio.toString(), 'ID3-audio', String(type));
  }
  type = 'text/html';
  assert.equal((await speech.synthesize(request()).catch((e) => e)).kind, 'bad_answer');
});
