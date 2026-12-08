# Inworld TTS for Gladys Assistant

Unofficial [Gladys Assistant](https://gladysassistant.com) integration, not
affiliated with Inworld AI: a **text-to-speech provider** (manifest type
`tts`) that speaks the Gladys announcements with the voices of **Inworld TTS**
(built-in voices or the voices of your workspace), billed per character of
text to your own Inworld account.

- One Inworld voice per language (French, English, German), the model
  (`inworld-tts-2-flash`, the cheapest, or `inworld-tts-2`) and the speaking
  speed;
- cost guards: each text cut to a character bound, a limit in characters over
  a sliding 24 hours kept in `/data` (20,000 by default), a reserve budget of
  2 requests in 24 hours while `/data` cannot be written, the same sentence
  replayed from memory, no retry that could be billed twice, every request
  that may have been billed kept counted;
- the official REST API (`POST /tts/v1/voice`, Basic key, JSON in, MP3 in
  Base64 out) through Node's own `fetch`: no dependency beyond the Gladys SDK.

Needs Gladys 5.3.0 or later. Never tested with a real Inworld account yet
(built from the Inworld documentation, tested against a local imitation).

Documentation: [English](docs/en.md) · [Français](docs/fr.md).

## Development

```bash
npm install
npm test            # node --test
npm run lint
npm run format:check
npm run mutants     # mutation check of the guards (scripts/mutants.json), with memcap
npm run cover       # regenerates cover.png
```

Rules for contributors and coding assistants: [CLAUDE.md](CLAUDE.md).
Open points and decisions: [TODO.md](TODO.md).

## Credits and license

Apache-2.0 ([LICENSE](LICENSE)). See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Inworld and its logo are trademarks of Theai, Inc. (Inworld AI). This integration is unofficial and is not affiliated with, endorsed or sponsored by Theai, Inc.
