// -----------------------------------------------------------------------------
// Inworld text to speech through its official REST API
// (POST https://api.inworld.ai/tts/v1/voice, `Authorization: Basic <key>`,
// JSON in, JSON out: the MP3 in `audioContent` as Base64, the characters
// processed in `usage.processedCharactersCount`). One request per call, never
// retried (a retried synthesis may be billed twice and the answer has to fit
// the Gladys deadline); redirects never followed (the Authorization header
// would follow them); the answer read no further than the clip the SDK
// accepts. Every failure becomes a SpeechError whose `kind` drives the app;
// its message never carries the key nor the body of the answer (it may quote
// the text).
// -----------------------------------------------------------------------------

import { ENDPOINT, MAX_ANSWER_BYTES, MAX_AUDIO_BYTES, MP3_BIT_RATE } from './constants.js';

export class SpeechError extends Error {
  /**
   * @param {'refused'|'denied'|'no_credit'|'throttled'|'unavailable'|'invalid'|'timeout'|'network'|'bad_answer'|'too_large'} kind
   */
  constructor(kind, { status, code, detail, retryAfterMs, sent = true } = {}) {
    super(`Inworld: ${kind}${code ? ` (${code})` : ''}`);
    this.name = 'SpeechError';
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.retryAfterMs = retryAfterMs;
    // false only when the request certainly never reached Inworld.
    this.sent = sent;
  }
}

// The connection itself failed: nothing left this machine.
const NOT_SENT = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/** An MP3 starts with an ID3 tag or an MPEG audio frame sync (11 bits set). */
export function looksLikeMp3(buf) {
  if (buf.length < 3) return false;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true; // "ID3"
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
}

/** Seconds of a Retry-After header (numbers only), bounded by the caller. */
function retryAfterOf(headers) {
  const raw = headers?.get?.('retry-after');
  if (typeof raw !== 'string' || !/^\d{1,6}$/.test(raw.trim())) return undefined;
  return Number(raw.trim()) * 1000;
}

/** The SpeechError of an HTTP status other than 200 (the body is never read). */
export function classifyStatus(status, headers, type) {
  // `redirect: 'manual'` gives an opaque redirect (type "opaqueredirect",
  // status 0): a 3xx the integration never follows, so not a status of Inworld.
  if (type === 'opaqueredirect' || status === 0) {
    return new SpeechError('bad_answer', { status: 0, code: 'redirect' });
  }
  const code = `HTTP ${status}`;
  // 401: UNAUTHENTICATED, an invalid, deleted or expired key.
  if (status === 401) return new SpeechError('refused', { status, code });
  // 402: not documented; read as no credit left. Not a refusal of the key.
  if (status === 402) {
    return new SpeechError('no_credit', { status, code, retryAfterMs: retryAfterOf(headers) });
  }
  // 403: not documented (a plan, a model, a voice of another workspace);
  // never a refusal of the key.
  if (status === 403) return new SpeechError('denied', { status, code });
  if (status === 429) {
    return new SpeechError('throttled', { status, code, retryAfterMs: retryAfterOf(headers) });
  }
  if (status >= 500) {
    return new SpeechError('unavailable', { status, code, retryAfterMs: retryAfterOf(headers) });
  }
  if (status >= 300 && status < 400) return new SpeechError('bad_answer', { status, code });
  // 400 (INVALID_ARGUMENT), 404 (a voice not found), others: the voice, the
  // model, the language, the request.
  return new SpeechError('invalid', { status, code, detail: code });
}

/** The SpeechError of a failed fetch (no HTTP answer). */
export function classifyNetwork(err, signal) {
  if (err instanceof SpeechError) return err;
  if (signal?.aborted || err?.name === 'AbortError' || err?.name === 'TimeoutError') {
    return new SpeechError('timeout', { code: 'timeout' });
  }
  const code = err?.cause?.code ?? err?.code;
  const known = typeof code === 'string' && /^[A-Z_]{2,40}$/.test(code) ? code : 'network';
  return new SpeechError('network', { code: known, sent: !NOT_SENT.has(code) });
}

/** Reads a fetch body to a Buffer, never past `max` bytes; `signal` aborts it. */
export async function readBounded(body, max, signal) {
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        reader.cancel().catch(() => {});
        throw new SpeechError('too_large', { code: 'too_large' });
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof SpeechError) throw err;
    reader.cancel().catch(() => {});
    throw classifyNetwork(err, signal);
  }
  return Buffer.concat(chunks, size);
}

/** The JSON body of a request (only documented fields). */
export function buildBody({ text, voice, model, speed, locale }) {
  const audioConfig = { audioEncoding: 'MP3', bitRate: MP3_BIT_RATE };
  if (speed !== '1') audioConfig.speakingRate = Number(speed);
  const body = { text, voiceId: voice, modelId: model, audioConfig };
  if (locale) body.language = locale;
  return body;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * The clip and the characters of a 200 answer: `audioContent` strict Base64
 * decoding to an MP3 of 5 MB at most; `usage.processedCharactersCount` a
 * whole number, or undefined when absent or not one.
 */
export function readAnswer(buf) {
  let json;
  try {
    json = JSON.parse(buf.toString('utf8'));
  } catch {
    throw new SpeechError('bad_answer', { code: 'not_json' });
  }
  const b64 = json?.audioContent;
  if (typeof b64 !== 'string' || b64.length === 0) {
    throw new SpeechError('bad_answer', { code: 'empty' });
  }
  if (b64.length % 4 !== 0 || !BASE64.test(b64)) {
    throw new SpeechError('bad_answer', { code: 'not_base64' });
  }
  if ((b64.length / 4) * 3 > MAX_AUDIO_BYTES + 2) {
    throw new SpeechError('too_large', { code: 'too_large' });
  }
  const audio = Buffer.from(b64, 'base64');
  if (audio.length > MAX_AUDIO_BYTES) throw new SpeechError('too_large', { code: 'too_large' });
  if (!looksLikeMp3(audio)) throw new SpeechError('bad_answer', { code: 'not_mp3' });
  const n = json?.usage?.processedCharactersCount;
  const characters = Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  return { audio, characters };
}

/**
 * One client per key: `synthesize` resolves `{ audio, characters }`
 * (`characters`: what Inworld says it processed, undefined when it does not
 * say; the app never counts less than the text it sent).
 * @param {{ key: string, endpoint?: string, userAgent: string, fetch?: typeof fetch }} options
 */
export function createSpeech({ key, endpoint = ENDPOINT, userAgent, fetch: fetchImpl = fetch }) {
  return {
    /** @param {{ text: string, voice: string, model: string, speed: string, locale?: string, signal: AbortSignal }} request */
    async synthesize({ text, voice, model, speed, locale, signal }) {
      let res;
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${key}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': userAgent,
          },
          body: JSON.stringify(buildBody({ text, voice, model, speed, locale })),
          redirect: 'manual',
          signal,
        });
      } catch (err) {
        throw classifyNetwork(err, signal);
      }
      if (res.status !== 200 || res.type === 'opaqueredirect') {
        res.body?.cancel().catch(() => {});
        throw classifyStatus(res.status, res.headers, res.type);
      }
      const type = String(res.headers.get('content-type') ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (type !== 'application/json' && type !== '') {
        res.body?.cancel().catch(() => {});
        throw new SpeechError('bad_answer', { code: 'content_type' });
      }
      const length = Number(res.headers.get('content-length'));
      if (Number.isFinite(length) && length > MAX_ANSWER_BYTES) {
        res.body?.cancel().catch(() => {});
        throw new SpeechError('too_large', { code: 'too_large' });
      }
      const buf = await readBounded(res.body, MAX_ANSWER_BYTES, signal);
      if (buf.length === 0) throw new SpeechError('bad_answer', { code: 'empty' });
      return readAnswer(buf);
    },
    destroy() {},
  };
}
