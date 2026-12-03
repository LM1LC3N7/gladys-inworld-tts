// -----------------------------------------------------------------------------
// Configuration: the values of the `config_schema`, checked. `readConfig`
// never throws: it returns `{ ok: true, ... }` or `{ ok: false, reason }`, the
// reason being an i18n key (an invalid value is never shown back).
// -----------------------------------------------------------------------------

import {
  DEFAULT_DAILY_LIMIT,
  DEFAULT_MAX_TEXT_CHARS,
  DEFAULT_MODEL,
  DEFAULT_VOICE,
  LANGUAGES,
  MAX_DAILY_LIMIT,
  MAX_MAX_TEXT_CHARS,
  MIN_DAILY_LIMIT,
  MIN_MAX_TEXT_CHARS,
  MODELS,
  SPEEDS,
} from './constants.js';

export const DEFAULTS = {
  model: DEFAULT_MODEL,
  default_language: 'en',
  speed: '1',
  daily_char_limit: DEFAULT_DAILY_LIMIT,
  max_text_chars: DEFAULT_MAX_TEXT_CHARS,
};

// An Inworld API key: the Base64 credentials copied from the Portal ("Basic
// (Base64)"), sent as is after `Basic `; a pasted `Basic ` prefix is taken
// off. Base64 only: no space, no control character (it goes in a header).
const KEY = /^[A-Za-z0-9+/]{16,1024}={0,2}$/;
// An Inworld voice: a built-in name (`Ashley`, `Dennis`, possibly accented)
// or a voice of the workspace (`{workspace}__{voice}`): letters, digits, `_`
// and `-`, nothing else (no `.`, `:`, `/`, space).
const VOICE_ID = /^[\p{L}\p{N}_-]{1,128}$/u;

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const pick = (value, allowed, fallback) => {
  // A choice that is not a string (a number, an array) is not a choice: refused.
  if (value !== undefined && value !== null && typeof value !== 'string') return { bad: true };
  const v = text(value);
  if (v === '') return { value: fallback };
  return allowed.includes(v) ? { value: v } : { bad: true };
};

/** The key of the field: a pasted `Basic ` prefix taken off. */
export function keyOf(value) {
  return text(value).replace(/^basic\s+/i, '');
}

/** The voice id of a field: '' when empty, undefined when invalid. */
export function voiceIdOf(value) {
  if (value !== undefined && value !== null && typeof value !== 'string') return undefined;
  const v = text(value).normalize('NFC');
  if (v === '') return '';
  return VOICE_ID.test(v) ? v : undefined;
}

/** A whole number between min and max, or the fallback when empty; undefined when invalid. */
function intOf(raw, min, max, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  // Strict: '' or a decimal is not a number of characters.
  if (typeof raw === 'string' && !/^\d+$/.test(text(raw))) return undefined;
  const n = typeof raw === 'number' ? raw : Number(text(raw));
  if (!Number.isInteger(n) || n < min || n > max) return undefined;
  return n;
}

/**
 * @param {Record<string, unknown>} raw the values from Gladys
 */
export function readConfig(raw = {}) {
  const config = raw && typeof raw === 'object' ? raw : {};
  const key = keyOf(config.api_key);
  if (!key) return { ok: false, reason: 'not_configured' };
  if (!KEY.test(key)) return { ok: false, reason: 'key_invalid' };

  const model = pick(config.model, MODELS, DEFAULTS.model);
  if (model.bad) return { ok: false, reason: 'model_invalid' };
  const voices = {};
  for (const lang of LANGUAGES) {
    const id = voiceIdOf(config[`voice_${lang}`]);
    if (id === undefined) return { ok: false, reason: 'voice_invalid' };
    voices[lang] = id;
  }
  const language = pick(config.default_language, LANGUAGES, DEFAULTS.default_language);
  if (language.bad) return { ok: false, reason: 'language_invalid' };
  const speed = pick(config.speed, SPEEDS, DEFAULTS.speed);
  if (speed.bad) return { ok: false, reason: 'speed_invalid' };

  const dailyLimit = intOf(
    config.daily_char_limit,
    MIN_DAILY_LIMIT,
    MAX_DAILY_LIMIT,
    DEFAULTS.daily_char_limit,
  );
  if (dailyLimit === undefined) return { ok: false, reason: 'limit_invalid' };
  const maxTextChars = intOf(
    config.max_text_chars,
    MIN_MAX_TEXT_CHARS,
    MAX_MAX_TEXT_CHARS,
    DEFAULTS.max_text_chars,
  );
  if (maxTextChars === undefined) return { ok: false, reason: 'max_text_invalid' };

  return {
    ok: true,
    key,
    model: model.value,
    voices,
    defaultLanguage: language.value,
    speed: speed.value,
    dailyLimit,
    maxTextChars,
  };
}

/** The Gladys language of a request ('fr', 'fr-FR', 'FR' -> 'fr'); the default otherwise. */
export function languageOf(config, language) {
  const lang = typeof language === 'string' ? language.slice(0, 2).toLowerCase() : '';
  return LANGUAGES.includes(lang) ? lang : config.defaultLanguage;
}

/**
 * The voice of a language: its own, else the one of the default language,
 * else the default voice (Inworld needs one: `voiceId` is required).
 */
export function voiceOf(config, lang) {
  return config.voices[lang] || config.voices[config.defaultLanguage] || DEFAULT_VOICE;
}
