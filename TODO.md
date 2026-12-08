# TODO

## Before announcing

- [ ] Test on a real Gladys 5.3+ with a real Inworld account (On-Demand plan):
      the Test button, a "Play a notification" scene action on a Sonos or Cast
      speaker, a wrong key, an unknown voice ID, a French and a German voice.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store
      (after the first release: the store validator needs the GHCR image).
- [ ] Store fields left out of the manifest on purpose (Louis' rule):
      keywords `Inworld`, `TTS`, `text-to-speech`, `voice cloning`,
      `synthèse vocale`; no `countries` (worldwide).

## To confirm on a real account (built without one, from docs.inworld.ai)

- [ ] The `Content-Type` of a 200 answer (assumed `application/json`; none
      is accepted too, anything else is refused).
- [ ] The status of a voice that does not exist (400 or 404 expected:
      "invalid", kept counted).
- [ ] The status of an account that cannot pay (402 assumed; the docs only say
      API use is "disabled" after failed payments): maybe 403 or 429 instead.
- [ ] Whether an error status is ever billed. Unknown, so every answered
      request stays counted (lesson of lot 27 wave 2): only a connection that
      never opened is given back. A rate-limited request "is not processed"
      per the rate-limits page, but the concurrency 429 is another limit type:
      kept counted all the same.
- [ ] `usage.processedCharactersCount` against the text sent (assumed equal
      or larger; a larger one is added to the count).
- [ ] The built-in voices good for French and German (the default `Ashley`
      speaks them through cross-lingual synthesis).

## Later

- More languages than the three of the Gladys interface, if Gladys starts
  sending them (Inworld takes 200+).
- Cache of the clips in `/data` (today in memory only, lost at a restart).
- `deliveryMode` (TTS-2 only) and `applyTextNormalization` as options.

## Decisions

- **0.1.0 set by hand** in package.json, package-lock.json and the manifest
  (`docker_image` `ghcr.io/lm1lc3n7/gladys-inworld-tts:0.1.0`); the Release
  workflow takes over afterwards. The User-Agent reads the version from
  package.json; no test pins it.
- **`gladys_version: ">=5.3.0"`**: the `tts` type arrived with Gladys 5.3.0.
- **Built on gladys-fish-audio** (same guards, same structure): `/data`,
  queue, pause, refusal, cache, status, Test button.
- **REST API through Node's `fetch`**, not the Inworld SDKs nor the CLI: no
  dependency beyond the Gladys SDK. Only documented fields are sent: `text`,
  `voiceId`, `modelId`, `audioConfig.audioEncoding: "MP3"`,
  `audioConfig.bitRate: 128000`, `audioConfig.speakingRate` (only when not 1),
  `language` (BCP-47). No `sampleRateHertz` (a rate above the model's native
  one fails the request).
- **Key**: the "Basic (Base64)" credentials of the Portal, sent after
  `Basic ` as Inworld documents (never encoded again); a pasted `Basic `
  prefix is taken off; Base64 only (16 to 1,024 characters, `=` padding).
  Test keys are built at run time (Base64 of a made-up `id:secret`).
- **Answer**: JSON read no further than 7 MB (the 5 MB clip the SDK accepts in
  Base64), strict Base64, MP3 checked (ID3 or frame sync).
- **`redirect: 'manual'`**: fetch would carry the Authorization header to a
  redirect target; a 3xx is a bad answer.
- **No retry anywhere**: a retried synthesis may be billed twice and the
  answer must fit the 30 s of Gladys (25 s budget).
- **Models**: `inworld-tts-2-flash` (default, 15 USD per million characters,
  the "low cost" one) and `inworld-tts-2` (25 USD); not the deprecated 1.5
  models nor the discontinued 1 models.
- **Voices**: one optional voice ID per language (letters, accented too,
  digits, `_`, `-`; 128 at most; NFC); an empty one takes the voice of the
  default language, else `Ashley` (`voiceId` is required by Inworld; Ashley
  is the voice of every documentation example). The language always goes with
  the request, so the voice speaks it. Not checked at start-up (no call at
  start-up).
- **Limit over a sliding 24 h, not a calendar day** (brief of lot 27): 20,000
  characters by default; entries (time, characters) on the monotonic clock,
  joined within 10 min (the joined entry moves forward: it expires late,
  never early), written to `/data` as wall times; read back: older than 24 h
  dropped, ahead of the clock counted from now for a full 24 h, at most 200
  read (more: one entry, as late as the latest).
- **Characters counted as Inworld bills them**: UTF-16 code units of the text
  sent (`text.length`), never below `usage.processedCharactersCount`.
- **Given back only when the request certainly never left** (connection
  refused, DNS, unreachable): any answered status, a timeout, a cut, a bad
  clip stays counted (lesson of lot 27 wave 2: only what the docs describe as
  not processed may be given back, and Inworld describes none for this
  endpoint with certainty).
- **Reserve budget** while `/data` was never read or cannot be written: 2
  requests whose count was not saved in 24 h (monotonic, in memory), on top of
  the normal limit; the status says it (`not_persisted`, then
  `limit_fallback`); lifted when `/data` is written again. A `/data` truly
  empty (first start) keeps the normal limit.
- **Texts bounded**: cut to `max_text_chars` (1,000 by default, 100 to 2,000),
  at a space in the second half when there is one, never inside a surrogate
  pair. Cut rather than refused: an alarm announcement half said beats none.
- **Only a 401 is a refusal**. A 402 pauses like a 429 or a 5xx (60 s doubled
  up to 1 h) and says "cannot pay"; a 403 is "denied", never a refusal, no
  pause.
- **Refused key**: two 8-bit HMAC-SHA-256 prints (labels `a` and `b`) under a
  random salt in `/data`; the full hash in memory only, so a new key is always
  tried in the same process; after a restart another key collides only if
  both prints coincide (1/65,536), and the Test button clears it.
- **The body of an error answer is never read nor shown**: it could quote the
  text; the status code says enough.
- **No call at start-up or on a schedule**: the key is checked by the first
  announcement or the Test button. The status says "Ready", not "Connected".
- **Cache**: 50 clips, 20 MB of base64, 7 days, in memory only; identical
  requests at the same moment share the request in flight.
- **No categories beyond `assistants`** (the spec of the `tts` type).
- **Concurrency 2** (On-Demand allows 5 per account, shared across keys):
  leaves room for the user's other uses of the account.
- **Mutation check**: 97 mutants in `scripts/mutants.json`, all killed. The
  early check of the decoded size of `audioContent` (before `Buffer.from`) is
  kept but has no mutant: the check after decoding gives the same answer (an
  equivalent mutant), the early one only spares decoding a bounded 7 MB.
- **ws 8.23.1** in the lock (`npm audit fix`, GHSA-37g9-w4hg-h9qr in the SDK's
  `ws` 8.0.0 to 8.22.2).

## Next patch

- Review r2 minors (`_lots/lot27/reviews/inworld-tts-r2.md`): docs should say how to lift the 24 h lock left by an unreadable /data entry (delete `/data/inworld-tts.json`); say in the `daily_char_limit` description of the manifest (en, fr) that the text is cut at the limit; `src/app.js:660` reserves a spare-budget slot only when `degraded()` at the guard, so a rare case (unsaved send still in the 24 h, /data back, slow writes, 2 simultaneous announcements) gives 3 sends: always reserve, remove when `saved`.
- 2026-12-08 — Logo: permitted; Brand and press kit linked from https://inworld.ai/ (https://inworld.ai/brand: the logo may be used to refer to Inworld, unaltered, without implying a partnership), file https://inworld.ai/media/brand/kit/inworld-logo-black.svg copied as is to assets/logo.svg; holder read in https://inworld.ai/terms: Theai, Inc. dba Inworld AI.
