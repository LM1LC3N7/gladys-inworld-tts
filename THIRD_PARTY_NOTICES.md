# Third-party notices

## Gladys integration SDK

`@gladysassistant/integration-sdk` (Apache-2.0) is installed from npm and
shipped in the Docker image under `node_modules/` with its own license file.

## Inworld

"Inworld" is the name of the service this integration talks to, used only to
name it. No Inworld code is used (neither its Python nor its Node.js SDK, nor
its CLI): the integration calls the public Inworld TTS REST API
(`docs.inworld.ai/api-reference/ttsAPI/texttospeech/synthesize-speech`) with
Node's built-in `fetch`. The models, prices and limits of `src/constants.js`
follow the public Inworld documentation.

Inworld and its logo are trademarks of Theai, Inc. (Inworld AI). This integration is unofficial and is not affiliated with, endorsed or sponsored by Theai, Inc.
