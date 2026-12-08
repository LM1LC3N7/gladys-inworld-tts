# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-08

### Changed

- Cover: the official logo of Inworld (with its trademark notice)

## [0.1.1] - 2026-12-03

### Added

- First version: Inworld TTS as the text-to-speech provider of Gladys (type
  `tts`, Gladys 5.3.0+), with the API key of the user's own account
  (official REST API `POST /tts/v1/voice`, MP3 128 kbit/s).
- One Inworld voice per language (French, English, German), sent with its
  language (`fr-FR`, `en-US`, `de-DE`); model `inworld-tts-2-flash` or
  `inworld-tts-2`; speaking speed.
- Cost guards: each text cut to a character bound (1,000 by default), a limit
  in characters over a sliding 24 hours kept in `/data` (20,000 by default),
  counted before a request leaves and never below what Inworld says it
  processed; every request that may have been billed stays counted; a reserve
  budget of 2 requests in 24 hours while `/data` is unread or cannot be
  written; clips replayed from memory for the same text, voice, model and
  speed; identical requests at the same moment sharing one request; no retry;
  at most 2 requests at once.
- A key refused (HTTP 401) never sent again until it changes or the Test
  button succeeds; a pause after a throttling, a server error or HTTP 402
  (60 s doubled up to 1 h, `Retry-After` up to 6 h), kept across a restart.
- "Test the voice" button.

### Fixed (review r1, before the first release)

- A `processedCharactersCount` out of proportion (above 2,000, Inworld's bound
  for one request, or 4 times the text) is ignored with a warning instead of
  locking the module, and an unreadable `/data` entry counts as the highest
  limit instead of being dropped (the count never starts again from 0).
- The reserve budget holds for requests at the same moment: its place is taken
  before the count is written (never more than 2 unsaved requests).
- `stop()` waits 1 s at most for a write of `/data` that hangs.
- A 24 h limit below the text bound cuts the text to the limit instead of
  refusing it with "0 sent".
- Tests of `/data` reading that do not rely on `chmod` (they run as root too).

[Unreleased]: https://github.com/LM1LC3N7/gladys-inworld-tts/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-inworld-tts/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-inworld-tts/releases/tag/v0.1.1
