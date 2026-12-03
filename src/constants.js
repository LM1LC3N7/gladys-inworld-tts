// -----------------------------------------------------------------------------
// Fixed values: the Inworld models offered, the speeds, and the limits the
// integration holds itself to.
//
// From the Inworld documentation (docs.inworld.ai, "Synthesize speech", "TTS
// Models", "Billing", "Rate limits", December 2026): POST
// https://api.inworld.ai/tts/v1/voice, `Authorization: Basic <key>` (the
// Base64 credentials copied from the Portal), JSON in, JSON out with the clip
// in `audioContent` (Base64) and `usage.processedCharactersCount`. At most
// 2,000 characters (UTF-16 code units) per request; billed per million
// characters of input text as written (spaces, punctuation and tags count,
// a character outside the Basic Multilingual Plane counts 2): 15 USD for
// inworld-tts-2-flash, 25 USD for inworld-tts-2 (On-Demand plan). 5
// concurrent generations on the On-Demand plan, per account; 429 (often
// without Retry-After) when exceeded.
// -----------------------------------------------------------------------------

export const ENDPOINT = 'https://api.inworld.ai/tts/v1/voice';

/**
 * The models offered (`modelId`): TTS-2 Flash (cheapest, the default) and
 * TTS-2. Left out: inworld-tts-1.5-max / -mini (deprecated), inworld-tts-1 /
 * -1-max (discontinued, routed to newer models).
 */
export const MODELS = ['inworld-tts-2-flash', 'inworld-tts-2'];
export const DEFAULT_MODEL = 'inworld-tts-2-flash';

/** The Gladys languages, each with its own voice, sent as a BCP-47 tag. */
export const LANGUAGES = ['fr', 'en', 'de'];
export const LOCALES = { fr: 'fr-FR', en: 'en-US', de: 'de-DE' };

/**
 * The voice used when none is set: "Ashley", the built-in voice of every
 * example of the Inworld documentation; with `language` set, TTS-2 speaks
 * the target language with it (cross-lingual synthesis).
 */
export const DEFAULT_VOICE = 'Ashley';

/** `audioConfig.speakingRate` (Inworld accepts 0.5 to 1.5); '1' sends none. */
export const SPEEDS = ['0.8', '0.9', '1', '1.1', '1.25'];

/** MP3 at 128 kbit/s (Inworld's default): small clips every speaker plays. */
export const MP3_BIT_RATE = 128_000;

export const ACTIONS = { TEST: 'test_voice' };

/** Inworld takes 2,000 characters (UTF-16 code units) per request; the SDK caps the text at 2,000 too. */
export const MAX_TEXT_CHARS = 2000;
export const DEFAULT_MAX_TEXT_CHARS = 1000;
export const MIN_MAX_TEXT_CHARS = 100;
export const MAX_MAX_TEXT_CHARS = 2000;

/** The clip the SDK accepts (decoded), and the JSON answer carrying it in Base64, read no further. */
export const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
export const MAX_ANSWER_BYTES = Math.ceil((MAX_AUDIO_BYTES * 4) / 3) + 64 * 1024;
/** Gladys waits 30 s for the ack: the whole answer fits in 25 s, queue included. */
export const DEADLINE_MS = 25_000;
/** Requests in flight at once (On-Demand allows 5 per account); the others wait in a bounded queue. */
export const MAX_IN_FLIGHT = 2;
export const MAX_WAITING = 8;

/** Pause after a throttling, a server error or no credit: 60 s, doubled up to 1 h; a Retry-After up to 6 h. */
export const PAUSE_MIN_MS = 60_000;
export const PAUSE_MAX_MS = 3_600_000;
export const RETRY_AFTER_MAX_MS = 6 * 3_600_000;

/** Clips kept in memory (same text, same voice, same model, same speed: not billed twice). */
export const CACHE_MAX_ENTRIES = 50;
export const CACHE_MAX_CHARS = 20 * 1024 * 1024;
export const CACHE_TTL_MS = 7 * 24 * 3_600_000;

/** /data read again on this timer while it cannot be read; the first read waits this long. */
export const STORE_RETRY_MS = 10_000;
export const STORE_LOAD_BUDGET_MS = 2_000;
/** The count is written to /data before a request leaves, waited for this long at most. */
export const SAVE_BUDGET_MS = 1_000;
/** getConfig() retried without end: 5 s, doubled up to 60 s. */
export const CONFIG_RETRY_MIN_MS = 5_000;
export const CONFIG_RETRY_MAX_MS = 60_000;
/** A synthesis arriving before the configuration was read waits for it this long at most. */
export const CONFIG_WAIT_MS = 3_000;

/** Limit in characters over a sliding 24 h: 20,000 cost 0.30 USD on TTS-2 Flash, 0.50 USD on TTS-2. */
export const DEFAULT_DAILY_LIMIT = 20_000;
export const MIN_DAILY_LIMIT = 500;
export const MAX_DAILY_LIMIT = 10_000_000;
export const WINDOW_MS = 24 * 3_600_000;
/**
 * The characters sent are kept as entries (time, characters); a send within
 * 10 min of the last entry joins it and moves it forward (an entry expires
 * late, never early): about 145 entries at most, 200 accepted from /data.
 */
export const USAGE_JOIN_MS = 10 * 60_000;
export const USAGE_MAX_ENTRIES = 200;
/**
 * While /data was never read (unreadable, read-only volume, not mounted) or
 * cannot be written, the count may be lost at a restart: only this many
 * requests whose count was not saved may leave in 24 h (kept in memory).
 */
export const FALLBACK_SENDS = 2;
