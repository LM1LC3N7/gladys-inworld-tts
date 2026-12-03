// -----------------------------------------------------------------------------
// The text-to-speech provider: Gladys sends a text and a language
// (onTtsSynthesize), the app picks the voice, asks Inworld for an MP3 and
// answers `audio/mpeg;base64,...` within 25 s (Gladys waits 30 s).
//
// What protects the Inworld bill (per character of text, UTF-16 code units)
// and the account:
//   - each text cut to a maximum number of characters (1,000 by default);
//   - a limit in characters over a sliding 24 h (20,000 by default), counted
//     before a request leaves and kept in /data; a request that may have
//     been billed stays counted (only one that certainly never left is given
//     back), and when Inworld says it processed more than the text sent, the
//     difference is added (never less than what Inworld bills);
//   - while /data is unread or cannot be written: 2 requests in 24 h at most;
//   - the same text in the same voice, model and speed served from memory
//     (7 days, 50 clips), and asked several times at once, one request shared;
//   - at most 2 requests in flight, 8 waiting, the others refused; never a
//     retry of a request that may have left;
//   - after a throttling (429), a server error or no credit left (402): a
//     pause (60 s doubled up to 1 h, a Retry-After up to 6 h), kept in /data,
//     on every path, Test included;
//   - a key refused by Inworld (401): nothing more sent with it until it
//     changes or the Test button succeeds (two 8-bit prints of a salted hash
//     in /data, the full hash in memory only: a new key is always tried).
// Time: every pause and the 24 h window on the monotonic clock; the wall
// clock only for /data (pause end and send times across a restart).
// -----------------------------------------------------------------------------

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { languageOf, readConfig, voiceOf } from './config.js';
import {
  ACTIONS,
  CACHE_MAX_CHARS,
  CACHE_MAX_ENTRIES,
  CACHE_TTL_MS,
  CONFIG_RETRY_MAX_MS,
  CONFIG_RETRY_MIN_MS,
  CONFIG_WAIT_MS,
  DEADLINE_MS,
  LANGUAGES,
  MAX_DAILY_LIMIT,
  MAX_IN_FLIGHT,
  MAX_TEXT_CHARS,
  MAX_WAITING,
  PAUSE_MAX_MS,
  PAUSE_MIN_MS,
  RETRY_AFTER_MAX_MS,
  SAVE_BUDGET_MS,
  FALLBACK_SENDS,
  LOCALES,
  USAGE_JOIN_MS,
  USAGE_MAX_ENTRIES,
  WINDOW_MS,
  STORE_LOAD_BUDGET_MS,
  STORE_RETRY_MS,
} from './constants.js';
import { both, t } from './i18n.js';
import { SpeechError } from './inworld.js';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const credsOf = (cfg) => cfg.key;
/**
 * Two 8-bit prints of the refused key under two labels: after a restart,
 * another key is taken for the refused one only if both coincide (1/65,536).
 */
export const prints = (salt, cfg) =>
  ['a', 'b'].map(
    (label) =>
      createHmac('sha256', salt)
        .update(`${label}\n${credsOf(cfg)}`)
        .digest()[0],
  );
const isInt = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const PAUSING = new Set(['throttled', 'unavailable', 'no_credit']);

/** Bounded wait: resolves `fallback` after `ms` if `promise` is slower. */
function within(promise, ms, timers, fallback) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = timers.setTimeout(() => resolve(fallback), Math.max(0, ms));
    }),
  ]).finally(() => timers.clearTimeout(timer));
}

/**
 * The characters Inworld bills for a text: its UTF-16 code units (a
 * character outside the Basic Multilingual Plane, an emoji, counts 2).
 */
export const billableChars = (text) => text.length;

/**
 * The most Inworld can plausibly say it processed for a text of `chars` UTF-16
 * code units: never more than its own bound for one request (2,000), nor more
 * than 4 times the text (a UTF-16 code unit is at most 3 bytes of UTF-8). A
 * larger figure is ignored (the text sent is counted): a wrong answer must
 * neither lock the module nor be thrown away at the next restart.
 */
export const plausibleChars = (chars) => Math.min(MAX_TEXT_CHARS, 4 * chars);

/**
 * A count read from /data: a number from 0 to the highest limit, rounded up;
 * anything else (larger, negative, a string, missing) is unknown and counts as
 * the highest limit: an entry that cannot be read never makes the count start
 * again from 0.
 */
const readChars = (chars) =>
  Number.isFinite(chars) && chars >= 0 && chars <= MAX_DAILY_LIMIT ? Math.ceil(chars) : undefined;

/**
 * The text cleaned: control characters, U+FFFE, U+FFFF and lone surrogates
 * become spaces, then at most `maxChars` UTF-16 code units (never half of a
 * surrogate pair), cut at the last space of the second half when there is
 * one (a whole word rather than half of one). Returns `{ text, cut }`.
 */
export function cleanText(raw, maxChars) {
  const text = String(raw ?? '')
    .slice(0, MAX_TEXT_CHARS + 1)
    // eslint-disable-next-line no-control-regex -- control characters are what it removes
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/[\uFFFE\uFFFF]|[\uD800-\uDFFF]/gu, ' ')
    .trim();
  const max = Math.min(maxChars, MAX_TEXT_CHARS);
  if (billableChars(text) <= max) return { text, cut: false };
  let end = max;
  // Never half of a pair: a high surrogate at the end goes with its low half.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  let kept = text.slice(0, end);
  const space = kept.search(/\s\S*$/);
  if (space >= kept.length / 2) kept = kept.slice(0, space);
  return { text: kept.trim(), cut: true };
}

const cacheKey = (model, voice, speed, language, text) =>
  sha256(JSON.stringify([model, voice, speed, language, text]));

export class InworldTtsApp {
  constructor({
    gladys,
    store,
    createSpeech,
    logger = console,
    now = () => performance.now(),
    wallNow = () => Date.now(),
    timers = { setTimeout, clearTimeout },
    userAgent = 'gladys-inworld-tts',
  }) {
    Object.assign(this, { gladys, store, createSpeech, logger, now, wallNow, timers, userAgent });
    this.stopped = false;
    // Configuration.
    this.config = null; // readConfig() result once read
    this.configRead = false;
    this.configLoop = null;
    this.configTimer = null;
    this.configWaiters = [];
    // /data.
    this.storeReady = false;
    this.loading = null;
    this.storeTimer = null;
    this.firstLoad = null;
    this.usage = []; // { at (monotonic), chars }, oldest first
    this.unsaved = []; // monotonic times of the requests sent while their count was not saved
    this.pauseUntil = 0; // monotonic
    this.pauseStep = 0;
    this.pauseCredit = false; // the pause comes from a 402 (no credit)
    this.refused = null; // { salt, fp: [a, b] } (persisted)
    this.refusedFull = null; // sha256 of the refused key, this process only
    this.succeeded = null; // the key of the last success, to drop a stale refusal
    // Requests.
    this.client = null;
    this.clientKey = null;
    this.inFlight = 0;
    this.waiting = [];
    this.controllers = new Set();
    this.cache = new Map();
    this.shared = new Map(); // cache key -> the promise of the request in flight
    this.cacheChars = 0;
    // Status.
    this.outcome = 'ready';
    this.outcomeVars = {};
    this.lastStatus = null;
    this.persisted = undefined; // last write to /data: true, false, or none yet
  }

  /** Handlers first, then /data, then the connection. */
  async start() {
    const { gladys } = this;
    gladys.onTtsSynthesize((text, language) => this.synthesize(text, language));
    gladys.onConfigUpdated(async (raw) => this.applyConfig(raw));
    gladys.onAction(ACTIONS.TEST, async (fields) => this.test(fields));
    gladys.on('connected', () => this.onConnected());
    this.firstLoad = this.loadStore();
    await gladys.connect();
  }

  async stop() {
    this.stopped = true;
    for (const timer of [this.configTimer, this.storeTimer]) this.timers.clearTimeout(timer);
    for (const w of this.waiting.splice(0)) {
      this.timers.clearTimeout(w.timer);
      w.reject(new Error(t('stopped')));
    }
    for (const c of this.controllers) c.abort();
    for (const w of this.configWaiters.splice(0)) w();
    this.client?.destroy();
    this.client = null;
    // A write of /data that hangs never holds the stop (1 s at most).
    await within(Promise.resolve(this.store.flush?.()), SAVE_BUDGET_MS, this.timers);
  }

  // --- Configuration -----------------------------------------------------------

  /** Every (re)connection: the configuration read again, the status published again. */
  onConnected() {
    this.lastStatus = null;
    this.refreshConfig(CONFIG_RETRY_MIN_MS);
    this.publishStatus();
  }

  /** getConfig() until it answers, 5 s doubled up to 60 s between tries, without end. */
  refreshConfig(delay) {
    if (this.configLoop || this.stopped) return;
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = null;
    this.configLoop = (async () => {
      try {
        const raw = await this.gladys.getConfig();
        if (this.stopped) return;
        this.applyConfig(raw);
      } catch (err) {
        if (this.stopped) return;
        this.logger.warn(`getConfig failed (${err?.name ?? 'error'}); retry in ${delay / 1000} s`);
        this.publishStatus();
        this.configTimer = this.timers.setTimeout(() => {
          this.configTimer = null;
          this.refreshConfig(Math.min(delay * 2, CONFIG_RETRY_MAX_MS));
        }, delay);
      } finally {
        this.configLoop = null;
      }
    })();
  }

  applyConfig(raw) {
    const cfg = readConfig(raw);
    const before = this.config;
    if (before?.ok && (!cfg.ok || credsOf(before) !== credsOf(cfg))) {
      this.client?.destroy();
      this.client = null;
      this.clientKey = null;
    }
    const sameKeys = before?.ok && cfg.ok && credsOf(before) === credsOf(cfg);
    this.config = cfg;
    this.configRead = true;
    // Key changed: the last outcome no longer says anything. The same key
    // saved again keeps it (no false reason, no temporary refusal).
    if (!sameKeys) {
      this.outcome = 'ready';
      this.outcomeVars = {};
    }
    for (const w of this.configWaiters.splice(0)) w();
    this.publishStatus();
  }

  /** Waits (bounded) for the configuration and the first read of /data. */
  async ready() {
    const waits = [];
    if (!this.configRead) {
      if (!this.configLoop && !this.configTimer) this.refreshConfig(CONFIG_RETRY_MIN_MS);
      waits.push(
        within(
          new Promise((resolve) => this.configWaiters.push(resolve)),
          CONFIG_WAIT_MS,
          this.timers,
        ),
      );
    }
    if (!this.storeReady && this.firstLoad) {
      waits.push(within(this.firstLoad, STORE_LOAD_BUDGET_MS, this.timers));
    }
    await Promise.all(waits);
    if (this.stopped) throw new Error(t('stopped'));
  }

  // --- /data ------------------------------------------------------------------------

  /** One read at a time; an unreadable /data is read again every 10 s, never overwritten. */
  loadStore() {
    if (this.loading || this.storeReady || this.stopped) return this.loading;
    this.loading = (async () => {
      try {
        const data = await this.store.load();
        if (this.stopped) return;
        this.merge(data);
      } catch (err) {
        if (this.stopped) return;
        this.logger.warn(`/data unreadable (${err?.message ?? 'error'}); read again in 10 s`);
        this.storeTimer = this.timers.setTimeout(() => {
          this.storeTimer = null;
          this.loadStore();
        }, STORE_RETRY_MS);
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  /** What /data says, merged with what happened since the start (never lost). */
  merge(data) {
    const now = this.now();
    const wall = this.wallNow();
    // Not a list (a foreign file): one entry that cannot be read.
    const usage = data?.usage == null || Array.isArray(data.usage) ? data?.usage : [data.usage];
    if (Array.isArray(usage)) {
      const read = [];
      let unknown = 0;
      for (const entry of usage.slice(0, USAGE_MAX_ENTRIES)) {
        const [at, raw] = Array.isArray(entry) ? entry : [];
        let chars = readChars(raw);
        if (chars === undefined) {
          unknown += 1;
          chars = MAX_DAILY_LIMIT;
        }
        // A send time that cannot be read: counted from now, for a full 24 h.
        const age = Number.isFinite(at) ? wall - at : 0;
        if (age >= WINDOW_MS) continue;
        // A send time ahead of the clock (clock behind, or was ahead when
        // /data was written): counted from now, for a full 24 h.
        if (chars > 0) read.push({ at: now - Math.max(0, age), chars });
      }
      if (unknown) {
        this.logger.warn(
          `/data: ${unknown} usage entries unreadable, each counted as ${MAX_DAILY_LIMIT} characters`,
        );
      }
      // More entries than this process ever writes: a foreign file, never
      // a reason to count less: they become one entry, as late as the latest.
      const entries =
        usage.length > USAGE_MAX_ENTRIES && read.length
          ? [
              {
                at: Math.max(...read.map((e) => e.at)),
                chars: read.reduce((sum, e) => sum + e.chars, 0),
              },
            ]
          : read;
      this.usage = [...entries, ...this.usage].sort((a, b) => a.at - b.at);
    }
    const pause = data?.pause;
    if (pause && Number.isFinite(pause.until)) {
      const left = pause.until - wall;
      // A date further than the longest pause is invalid (clock jumped, foreign file).
      if (left > 0 && left <= RETRY_AFTER_MAX_MS) {
        this.pauseUntil = Math.max(this.pauseUntil, now + left);
        if (pause.credit === true) this.pauseCredit = true;
      }
      if (isInt(pause.step, PAUSE_MIN_MS, PAUSE_MAX_MS)) {
        this.pauseStep = Math.max(this.pauseStep, pause.step);
      }
    }
    const refused = data?.refused;
    if (
      !this.refused &&
      refused &&
      typeof refused.salt === 'string' &&
      /^[0-9a-f]{32}$/.test(refused.salt) &&
      Array.isArray(refused.fp) &&
      refused.fp.length === 2 &&
      refused.fp.every((n) => isInt(n, 0, 255))
    ) {
      // A key that succeeded since the start lifts a refusal read late.
      const lifted = this.succeeded && this.matches(refused, this.succeeded);
      if (!lifted) this.refused = { salt: refused.salt, fp: [...refused.fp] };
    }
    this.storeReady = true;
    this.save();
    this.publishStatus();
  }

  snapshot() {
    const left = this.pauseUntil - this.now();
    return {
      usage: this.usage.map((e) => [Math.round(this.wallNow() - (this.now() - e.at)), e.chars]),
      pause:
        left > 0 || this.pauseStep
          ? {
              until: this.wallNow() + Math.max(0, left),
              step: this.pauseStep,
              credit: left > 0 && this.pauseCredit,
            }
          : null,
      refused: this.refused ? { salt: this.refused.salt, fp: [...this.refused.fp] } : null,
    };
  }

  /** Resolves true once written, false when /data is not read or the write failed. */
  save() {
    if (!this.storeReady) return Promise.resolve(false);
    return this.store.save(this.snapshot()).then(
      () => {
        this.setPersisted(true);
        return true;
      },
      (err) => {
        this.logger.warn(`/data not saved (${err?.message ?? 'error'})`);
        this.setPersisted(false);
        return false;
      },
    );
  }

  setPersisted(value) {
    if (this.persisted === value) return;
    this.persisted = value;
    this.publishStatus();
  }

  // --- Guards -------------------------------------------------------------------------

  matches(refused, cfg) {
    const [a, b] = prints(refused.salt, cfg);
    return a === refused.fp[0] && b === refused.fp[1];
  }

  /**
   * In this process the full hash decides (a new key is always tried); after
   * a restart, both 8-bit prints must coincide.
   */
  isRefused(cfg) {
    if (this.refusedFull) return this.refusedFull === sha256(credsOf(cfg));
    return Boolean(this.refused) && this.matches(this.refused, cfg);
  }

  pausedFor() {
    return Math.max(0, this.pauseUntil - this.now());
  }

  /** The characters sent in the last 24 h (older entries dropped). */
  used() {
    const now = this.now();
    while (this.usage.length && now - this.usage[0].at >= WINDOW_MS) this.usage.shift();
    return this.usage.reduce((sum, e) => sum + e.chars, 0);
  }

  /** Counts `chars` now; returns the entry (a refund goes back to it). */
  count(chars) {
    const now = this.now();
    const last = this.usage.at(-1);
    if (last && now - last.at < USAGE_JOIN_MS) {
      last.at = Math.max(last.at, now); // expires later, never earlier
      last.chars += chars;
      return last;
    }
    const entry = { at: now, chars };
    this.usage.push(entry);
    return entry;
  }

  /** The requests sent in the last 24 h while their count was not saved. */
  unsavedSends() {
    const now = this.now();
    this.unsaved = this.unsaved.filter((at) => now - at < WINDOW_MS);
    return this.unsaved.length;
  }

  /** Throws the reason nothing can be sent now (the order is the status order). */
  gate(cfg, chars, lang, { allowRefused = false } = {}) {
    if (!allowRefused && this.isRefused(cfg)) throw new Error(t('refused', lang));
    const left = this.pausedFor();
    if (left > 0) {
      throw new Error(
        t(this.pauseCredit ? 'no_credit' : 'paused', lang, { time: this.pauseEnd(left) }),
      );
    }
    const used = this.used();
    if (used + chars > cfg.dailyLimit) {
      throw new Error(t('limit_reached', lang, { limit: cfg.dailyLimit, used }));
    }
    if (this.degraded() && this.unsavedSends() >= FALLBACK_SENDS) {
      // The reserve budget only: try to write again (a volume that came
      // back lifts it), then say so.
      this.save();
      throw new Error(t('limit_fallback', lang, { sends: FALLBACK_SENDS }));
    }
  }

  /** /data never read, or its last write failed: the count may not survive a restart. */
  degraded() {
    return !this.storeReady || this.persisted === false;
  }

  /** Gives characters back to the entry they were counted in (if still in the window). */
  refund(chars, entry) {
    entry.chars = Math.max(0, entry.chars - chars);
    if (entry.chars === 0) this.usage = this.usage.filter((e) => e !== entry);
  }

  pauseEnd(left) {
    return new Date(this.wallNow() + left).toISOString().slice(11, 16);
  }

  // --- Queue ----------------------------------------------------------------------------

  acquire(deadline, lang) {
    if (this.inFlight < MAX_IN_FLIGHT) {
      this.inFlight += 1;
      return Promise.resolve();
    }
    if (this.waiting.length >= MAX_WAITING) return Promise.reject(new Error(t('busy', lang)));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      waiter.timer = this.timers.setTimeout(
        () => {
          this.waiting = this.waiting.filter((w) => w !== waiter);
          reject(new Error(t('timeout', lang)));
        },
        Math.max(0, deadline - this.now()),
      );
      this.waiting.push(waiter);
    });
  }

  release() {
    const next = this.waiting.shift();
    if (next) {
      this.timers.clearTimeout(next.timer);
      next.resolve(); // the slot passes on
    } else {
      this.inFlight -= 1;
    }
  }

  // --- Cache --------------------------------------------------------------------------

  cacheGet(key) {
    const hit = this.cache.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at > CACHE_TTL_MS) {
      this.cache.delete(key);
      this.cacheChars -= hit.audio.length;
      return undefined;
    }
    this.cache.delete(key);
    this.cache.set(key, hit); // most recent last
    return hit.audio;
  }

  cachePut(key, audio) {
    if (audio.length > CACHE_MAX_CHARS) return;
    const old = this.cache.get(key);
    if (old) {
      this.cache.delete(key);
      this.cacheChars -= old.audio.length;
    }
    this.cache.set(key, { audio, at: this.now() });
    this.cacheChars += audio.length;
    for (const [k, v] of this.cache) {
      if (this.cache.size <= CACHE_MAX_ENTRIES && this.cacheChars <= CACHE_MAX_CHARS) break;
      this.cache.delete(k);
      this.cacheChars -= v.audio.length;
    }
  }

  // --- Synthesis ----------------------------------------------------------------------

  /** onTtsSynthesize: the clip, or an error in the language of the request. */
  async synthesize(rawText, language) {
    const deadline = this.now() + DEADLINE_MS;
    const lang = typeof language === 'string' && language.startsWith('fr') ? 'fr' : 'en';
    await this.ready();
    const cfg = this.config;
    if (!cfg) throw new Error(t('config_unread', lang));
    if (!cfg.ok) throw new Error(t(cfg.reason, lang));
    // Never longer than the 24 h limit itself (a limit of 500 with texts of
    // 800: cut to 500, never refused with "0 sent").
    const bound = Math.min(cfg.maxTextChars, cfg.dailyLimit);
    const { text, cut } = cleanText(rawText, bound);
    if (!text) throw new Error(t('empty_text', lang));
    if (cut) this.logger.info(`text cut to ${billableChars(text)} characters (limit ${bound})`);
    const spoken = languageOf(cfg, language);
    const pick = (c) => ({ voice: voiceOf(c, spoken), language: LOCALES[spoken] });
    const picked = pick(cfg);
    const key = cacheKey(cfg.model, picked.voice, cfg.speed, picked.language, text);
    const cached = this.cacheGet(key);
    if (cached) return cached;
    // The same text in the same voice already asked (a scene announcing on
    // several speakers at once): one request, its answer or failure shared.
    const inFlight = this.shared.get(key);
    if (inFlight) return inFlight;
    const job = this.run({ text, pick, lang, deadline }).then((done) => {
      // Kept under the settings really used (they may have changed while it
      // waited in the queue).
      this.cachePut(cacheKey(done.model, done.voice, done.speed, done.language, text), done.audio);
      return done.audio;
    });
    this.shared.set(key, job);
    try {
      return await job;
    } finally {
      if (this.shared.get(key) === job) this.shared.delete(key);
    }
  }

  /** The Test button: a short sentence, sent even with a refused key (never during a pause). */
  async test(fields = {}) {
    const deadline = this.now() + DEADLINE_MS;
    await this.ready();
    const cfg = this.config;
    if (!cfg) throw new Error(t('config_unread'));
    if (!cfg.ok) throw new Error(t(cfg.reason));
    const wanted = typeof fields?.language === 'string' ? fields.language : '';
    const language = LANGUAGES.includes(wanted) ? wanted : cfg.defaultLanguage;
    const text = t(`test_sentence_${language}`);
    const started = this.now();
    const { bytes, voice, model } = await this.run({
      text,
      pick: (c) => ({ voice: voiceOf(c, language), language: LOCALES[language] }),
      lang: 'en',
      deadline,
      allowRefused: true,
    });
    const vars = () => ({
      model,
      voice,
      size: Math.max(1, Math.round(bytes / 1024)),
      ms: Math.round(this.now() - started),
    });
    return { en: t('test_ok', 'en', vars('en')), fr: t('test_ok', 'fr', vars('fr')) };
  }

  /**
   * Gate, queue, gate again, count, send. `pick(cfg)` gives the voice and
   * language: read again from the configuration after the queue (the voice,
   * the model or the speed may have changed meanwhile). The characters billed are
   * those of the text, whatever the settings.
   */
  async run({ text, pick, lang, deadline, allowRefused = false }) {
    const chars = billableChars(text);
    this.gate(this.config, chars, lang, { allowRefused });
    await this.acquire(deadline, lang);
    try {
      if (this.stopped) throw new Error(t('stopped', lang));
      // Things may have changed while waiting: the configuration, a refusal, a pause.
      const cfg = this.config;
      if (!cfg?.ok) throw new Error(t(cfg?.reason ?? 'config_unread', lang));
      const { voice, language } = pick(cfg);
      this.gate(cfg, chars, lang, { allowRefused });
      const left = deadline - this.now();
      if (left <= 0) throw new Error(t('timeout', lang));
      // Counted in memory before it leaves (the limit always holds while the
      // process runs), and written to /data first, 1 s at most: a slow,
      // read-only or unread /data never blocks an announcement (an alarm
      // matters more than a fraction of a cent). The status then says the
      // count is not saved; a crash at that moment may lose this request.
      const entry = this.count(chars);
      // Degraded: its place in the reserve budget taken now, before the first
      // await (two requests at once never both pass the guard).
      const reserved = this.degraded() ? this.now() : undefined;
      if (reserved !== undefined) this.unsaved.push(reserved);
      const unreserve = () => {
        const i = reserved === undefined ? -1 : this.unsaved.indexOf(reserved);
        if (i >= 0) this.unsaved.splice(i, 1);
      };
      const saved = await within(this.save(), SAVE_BUDGET_MS, this.timers, false);
      if (!saved) this.setPersisted(false);
      if (this.stopped) {
        this.refund(chars, entry); // never sent
        unreserve();
        throw new Error(t('stopped', lang));
      }
      // Saved: not one of the reserve budget. Not saved: one of the 2
      // requests allowed in 24 h while degraded.
      if (saved) unreserve();
      else if (reserved === undefined) this.unsaved.push(this.now());
      const started = this.now();
      let result;
      try {
        result = await this.send(cfg, { text, voice, locale: language }, left);
      } catch (err) {
        this.failed(err, cfg, chars, entry);
        throw new Error(this.message(err, lang), { cause: err });
      }
      // Inworld says it processed more than the text sent: the difference
      // counts too (never less than what Inworld bills), unless the figure
      // is out of proportion (ignored, said in the log without the text).
      if (result.characters > chars) {
        if (result.characters <= plausibleChars(chars)) this.count(result.characters - chars);
        else {
          this.logger.warn(
            `Inworld said it processed ${result.characters} characters for ${chars} sent; ignored (more than ${plausibleChars(chars)})`,
          );
        }
      }
      this.succeededWith(cfg);
      const kb = Math.round(result.audio.length / 1024);
      this.logger.info(
        `synthesized ${chars} characters (model ${cfg.model}, ${kb} KB, ${Math.round(this.now() - started)} ms)`,
      );
      return {
        audio: `audio/mpeg;base64,${result.audio.toString('base64')}`,
        bytes: result.audio.length,
        voice,
        language,
        model: cfg.model,
        speed: cfg.speed,
      };
    } finally {
      this.release();
    }
  }

  clientFor(cfg) {
    const key = sha256(credsOf(cfg));
    if (!this.client || this.clientKey !== key) {
      this.client?.destroy();
      this.client = this.createSpeech({ key: cfg.key, userAgent: this.userAgent });
      this.clientKey = key;
    }
    return this.client;
  }

  async send(cfg, { text, voice, locale }, left) {
    const controller = new AbortController();
    const timer = this.timers.setTimeout(() => controller.abort(), left);
    this.controllers.add(controller);
    try {
      return await this.clientFor(cfg).synthesize({
        text,
        voice,
        model: cfg.model,
        speed: cfg.speed,
        locale,
        signal: controller.signal,
      });
    } finally {
      this.timers.clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }

  succeededWith(cfg) {
    this.pauseStep = 0;
    this.pauseUntil = 0;
    this.pauseCredit = false;
    this.refused = null;
    this.refusedFull = null;
    this.succeeded = { key: cfg.key };
    this.outcome = 'working';
    this.outcomeVars = {};
    this.save();
    this.publishStatus();
  }

  failed(err, cfg, chars, entry) {
    const kind = err instanceof SpeechError ? err.kind : 'network';
    // Only a request that certainly never left (the connection itself
    // failed) is given back. Inworld documents no error status as "not
    // billed" (a 429, a 400 included): an answered request, a timeout, a cut
    // connection or a 200 whose clip is unusable stay counted.
    if (err instanceof SpeechError && err.sent === false) this.refund(chars, entry);
    if (kind === 'refused') {
      const salt = randomBytes(16).toString('hex');
      this.refused = { salt, fp: prints(salt, cfg) };
      this.refusedFull = sha256(credsOf(cfg));
      this.succeeded = null;
    } else if (PAUSING.has(kind)) {
      this.pauseStep = this.pauseStep ? Math.min(this.pauseStep * 2, PAUSE_MAX_MS) : PAUSE_MIN_MS;
      const asked = Number.isFinite(err.retryAfterMs)
        ? Math.min(err.retryAfterMs, RETRY_AFTER_MAX_MS)
        : 0;
      this.pauseUntil = this.now() + Math.max(this.pauseStep, asked);
      this.pauseCredit = kind === 'no_credit';
    }
    this.outcome = kind;
    this.outcomeVars = { detail: err?.detail ?? '' };
    this.logger.warn(
      `synthesis failed: ${kind}${err?.code ? ` (${err.code})` : ''}${err?.status ? ` HTTP ${err.status}` : ''}`,
    );
    this.save();
    this.publishStatus();
  }

  message(err, lang) {
    const kind = err instanceof SpeechError ? err.kind : 'network';
    if (PAUSING.has(kind)) {
      return t(kind === 'no_credit' ? 'no_credit' : 'paused', lang, {
        time: this.pauseEnd(this.pausedFor()),
      });
    }
    return t(kind, lang, { detail: err?.detail || err?.code || '' });
  }

  // --- Status -------------------------------------------------------------------------

  status() {
    if (!this.configRead) return { ok: false, key: 'config_unread' };
    const cfg = this.config;
    if (!cfg.ok) return { ok: false, key: cfg.reason };
    if (this.isRefused(cfg)) return { ok: false, key: 'refused' };
    const left = this.pausedFor();
    if (left > 0) {
      return {
        ok: false,
        key: this.pauseCredit ? 'no_credit' : 'paused',
        vars: { time: this.pauseEnd(left) },
      };
    }
    const used = this.used();
    if (used >= cfg.dailyLimit) {
      return { ok: false, key: 'limit_reached', vars: { limit: cfg.dailyLimit, used } };
    }
    if (this.degraded() && this.unsavedSends() >= FALLBACK_SENDS) {
      return { ok: false, key: 'limit_fallback', vars: { sends: FALLBACK_SENDS } };
    }
    // /data not read, read-only or slow: the count is not saved (the limit,
    // the pause and a refusal kept there may also be unknown).
    if (this.degraded() && (this.outcome === 'working' || this.outcome === 'ready')) {
      return { ok: true, key: 'not_persisted', vars: { sends: FALLBACK_SENDS } };
    }
    if (this.outcome === 'working') {
      return { ok: true, key: 'working', vars: { model: cfg.model, used: this.used() } };
    }
    if (this.outcome !== 'ready' && this.outcome !== 'refused' && !PAUSING.has(this.outcome)) {
      return { ok: false, key: this.outcome, vars: this.outcomeVars };
    }
    return { ok: true, key: 'ready' };
  }

  /** One setConnectionStatus per change of state. */
  publishStatus() {
    if (this.stopped) return;
    const { ok, key, vars = {} } = this.status();
    const message = both(key, vars);
    const id = JSON.stringify([ok, message]);
    if (id === this.lastStatus) return;
    this.lastStatus = id;
    Promise.resolve()
      .then(() => this.gladys.setConnectionStatus(ok, message))
      .catch((err) => {
        if (this.lastStatus === id) this.lastStatus = null;
        this.logger.warn(`setConnectionStatus failed (${err?.name ?? 'error'})`);
      });
  }
}
