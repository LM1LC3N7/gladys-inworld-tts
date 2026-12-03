# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration** of type `tts` (text-to-speech
provider, Gladys 5.3.0+): a Node.js service (Node 22+, ESM, no build step) in
its own sandboxed Docker container, talking to Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js)
and to **Inworld TTS** through its official REST API (`POST /tts/v1/voice`,
Node's `fetch`, no other dependency) with the API key of the user's own
account (`Authorization: Basic`), billed per character of text (UTF-16 code
units). Gladys sends a text (2,000 characters at most) and a language; the
integration answers an MP3 clip as `audio/mpeg;base64,...` within 25 s
(Gladys waits 30 s). Unofficial: not affiliated with Inworld AI.

## Commands

```bash
npm install
npm test                                  # node --test, the built-in runner
node --test test/app.test.js              # one file
node --test --test-name-pattern "limit"   # tests whose name matches
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run format                            # Prettier, fix in place
npm run mutants                           # mutation check (scripts/mutants.json), use memcap
npx github:GladysAssistant/integration-store .   # store admission checks
```

The CI (`.github/workflows/ci.yml`) runs `format:check`, `lint` and `test` on
Node 22 and 24, and builds the Docker image: run the three commands before
pushing.

## Architecture

```
index.js                          SDK wiring only: InworldTtsApp, FileStore, createSpeech
src/app.js                        InworldTtsApp: handlers, configuration, voice, text bound,
                                  cache, daily limit, queue, pause, refusal, status, Test button
src/inworld.js                       the only network access: one POST, error classes by
                                  status, bounded read of the clip (MP3 checked), no redirect
src/config.js                     the form, checked (never throws, never shows a bad value)
src/store.js                      /data/inworld-tts.json (count, pause, refusal)
src/constants.js                  endpoint, models, speeds, bounds, manifest keys
src/i18n.js                       runtime texts (en/fr)
gladys-assistant-integration.json manifest: type tts, config, Test action
docs/en.md, docs/fr.md            user documentation, re-hosted by Gladys (mandatory)
test/                             node --test: fake Gladys, scripted Inworld, virtual clock;
                                  test/inworld.test.js: the real fetch on a local server
scripts/                          cover.png generator, mutation runner and list
```

## Rules

- **The bill is the user's.** Only the current models (`inworld-tts-2-flash`,
  `inworld-tts-2`) are sent; never a retry; never a redirect followed; each
  text cut to `max_text_chars` (2,000 at most, Inworld's bound); the limit
  over a sliding 24 h (20,000 characters by default) counted BEFORE a request
  leaves, in UTF-16 code units, never below `usage.processedCharactersCount`
  (a figure above 2,000 or 4 times the text ignored, logged without the text;
  an unreadable /data entry counted as the highest limit, never as 0);
  given back only when the connection never opened (no Inworld status is
  documented as unbilled: 400, 402, 403, 429, 5xx stay counted). While /data
  is unread or cannot be written, at most 2 requests whose count was not
  saved in 24 h (in memory). The Test button respects the pause, the limit
  and the reserve budget.
- **Never the key** in a log, the status, an error, `/data` or a test fixture
  other than the made-up ones of `test/helpers/app.js`. The body of an
  Inworld error is never read (it may quote the text). The spoken text is never
  logged nor written to `/data` (only its length).
- **Only a 401 is a refusal** of the key; a 402 is "no credit" (a pause), a
  403 is "denied". A refused key is never sent again by itself; a new key is
  always tried (full hash in memory; two 8-bit prints in `/data`).
- **Throttling, 5xx or 402**: a pause on the monotonic clock (60 s doubled up
  to 1 h, Retry-After up to 6 h), its wall end in `/data`; the 24 h window on
  the monotonic clock too; the wall clock serves only `/data` (pause end and
  send times across a restart).
- **/data unreadable is not empty**: read again every 10 s, one read at a time,
  never written before it was read; a synthesis waits 2 s for it at most.
- **Config keys and the action key are forever** (`api_key`, `model`,
  `voice_fr|en|de`, `default_language`, `speed`, `daily_char_limit`,
  `max_text_chars`, `test_voice`): users store their values.
- **The container rootfs is read-only.** Write only under `/data`.
- **Versions belong to the Release workflow** (Actions → Release). Never edit
  `version` in `package.json` or in the manifest, nor the `docker_image` tag,
  by hand — except on the hand-pushed tag path, which bumps all three
  together before tagging. `test/manifest.test.js` checks they agree.
- **Changelog.** Every user-visible change adds a line under `## [Unreleased]`
  in `CHANGELOG.md` (`### Added`, `Changed`, `Fixed`, `Removed`, `Security`).
  Never write a version heading: the Release workflow moves the section, and it
  becomes the notes of the GitHub Release.
- **Manifest.** Texts are multi-language objects `{ "en": ..., "fr": ... }`:
  `label`, `description` and `placeholder` alike, never a plain string. The
  catalog `description` holds 10 to 100 characters per language. A field the
  older cores do not know needs a higher `gladys_version` minimum
  (`categories`: 4.86.0; `widgets`, `scene_triggers`, `scene_actions`,
  `type: "provider"`: 5.1.0). `test/manifest.test.js` ties the manifest to the
  code (defaults, action, scene and widget handlers): change both sides
  together.
- **User-facing text** is bilingual (English and French): action messages,
  manifest texts, and `docs/en.md` / `docs/fr.md`, kept in sync.
- **Style.** Prettier formats, ESLint catches mistakes. Comments explain why,
  in English. Tests never touch the network (the SDK tests talk to a local
  server on 127.0.0.1).
