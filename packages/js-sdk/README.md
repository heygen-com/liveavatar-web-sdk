# LiveAvatar Web SDK

## About

This is offical LiveAvatar supported client-side SDK.
This SDK library manages various LiveAvatar sessions, supporting the session initiation,
session management, and session cleanup.

## API Documentation

Please refer to us here https://docs.liveavatar.com

## Installation

Install the package in your project through package manager.

```bash
npm install @heygen/liveavatar-web-sdk
# or
pnpm install @heygen/liveavatar-web-sdk
```

## Usage

This library is meant for development use in various client-side facing JavaScript projects.
It's tailored to manage LiveAvatar sessions, handling the complexities of starting, stopping and various avatar actions. With just the session token, we help focus on the session complexity so you focus on building something great.

## Example Usage

```ts
import { LiveAvatarSession } from "@heygen/liveavatar-web-sdk";

// Make a backend call to grab the sessionToken
const { sessionToken } = await myBackendCallForSessionToken();
const userConfig = {
  // Opt in to automatic keep-alive. Defaults to false. When true, the SDK sends
  // a keep-alive request every minute while the session is connected.
  autoKeepAlive: true,
  // Microphone is on by default. For a text-only session that never opens the
  // microphone use:
  // voiceChat: { autoStart: false },
};

const session = new LiveAvatarSession(sessionToken, userConfig);

// Start the session
await session.start();

// Build something great with LiveAvatar

// Close the session
await session.stop();
```

### When a session fails to start

`start()` rejects when the session can't start, and `SESSION_DISCONNECTED` reports why:

- `SESSION_START_FAILED`: the start request, the room connection or another startup step failed. When the room connection fails, `UNKNOWN_REASON` comes first.
- The room or the server ended the session while the microphone or camera was starting, for example while the permission prompt was open. `start()` rejects with "The session ended while it was starting", and `SESSION_DISCONNECTED` is reported once with the reason it ended.

Either way the session is `DISCONNECTED`. Handle the end of a session in `SESSION_DISCONNECTED`, and use the rejection only to stop waiting on `start()`.

### Session config options

| Option          | Type               | Default   | Description                                                                                                                                                                                                                                                                                                        |
| --------------- | ------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `voiceChat`     | `VoiceChatConfig`  | `{}`      | Voice chat settings applied on connect. Default turns the microphone on unmuted. Pass `{ defaultMuted: true }` to start it muted, or `{ autoStart: false }` for a session that does not open the microphone until you call `voiceChat.start()`, such as a text-only session. Also accepts `deviceId` and `mode`.   |
| `autoKeepAlive` | `boolean`          | `false`   | Opt in to automatic keep-alive. When `true`, the SDK calls `keepAlive()` every 60 seconds while connected. Otherwise call `keepAlive()` yourself.                                                                                                                                                                  |
| `rtcConfig`     | `RTCConfiguration` | LiveKit's | WebRTC settings for the LiveKit connection, for networks where the default fails. `{ iceTransportPolicy: "relay" }` forces TURN; `iceServers` replaces LiveKit's ICE servers with your own, such as a self-hosted TURN server. Behind proxies that only pass HTTPS, use a `turns:` (TLS) URL on port 443.          |
| `video`         | `VideoInputConfig` | `{}`      | Camera and screen share settings (vision is in limited preview, see below). Nothing is sent until you call `videoInput.enableCamera()` or `startScreenShare()`; pass `{ defaultCameraEnabled: true }` to turn the camera on when the session connects. Also accepts `camera` and `screenShare` options, see below. |

### Camera and screen share (vision)

> **Vision is in limited preview.** It isn't available yet on sessions created with your API key. On those sessions, `videoInput` still turns the camera or screen share on, but the avatar doesn't see it. To join the preview, email support@liveavatar.com.

When a session is created with vision on, the avatar can see the user's camera or shared screen and talk about it. Send video with `session.videoInput`:

```ts
import {
  VideoInputEvent,
  VideoInputStopReason,
} from "@heygen/liveavatar-web-sdk";

// Turn the camera on (asks for permission). Pass a deviceId to pick a camera,
// or to switch cameras while it is on. If a switch rejects, the camera is
// still on, possibly with a different device: refresh the preview.
await session.videoInput.enableCamera({ deviceId });
await session.videoInput.disableCamera();

// Screen share must start from a user action such as a click.
await session.videoInput.startScreenShare();
await session.videoInput.stopScreenShare();

session.videoInput.on(VideoInputEvent.STARTED, (source) => {});
session.videoInput.on(VideoInputEvent.STOPPED, (source, reason) => {
  if (reason === VideoInputStopReason.ENDED) {
    // The user clicked the browser's "Stop sharing", or the camera went away.
  }
});
session.videoInput.on(VideoInputEvent.FAILED, (source, error) => {
  // error.name is "NotAllowedError" when the user denied the permission.
});

// For a local preview. Switching cameras replaces the track, so refresh the
// preview on TRACK_CHANGED too.
const showCamera = () => {
  const track = session.videoInput.cameraTrack;
  video.srcObject = track ? new MediaStream([track]) : null;
};
session.videoInput.on(VideoInputEvent.STARTED, showCamera);
session.videoInput.on(VideoInputEvent.TRACK_CHANGED, showCamera);
session.videoInput.on(VideoInputEvent.STOPPED, showCamera);
```

Camera and screen share can run together; the avatar looks at the screen share first. The avatar uses one frame per user turn, so the SDK sends few frames to save the user's CPU and upload:

| Source       | Option         | Default    | Description                                                                |
| ------------ | -------------- | ---------- | -------------------------------------------------------------------------- |
| Camera       | `deviceId`     | browser's  | Camera to use.                                                             |
| Camera       | `maxFramerate` | `2`        | Most frames per second sent. The local preview stays at the camera's rate. |
| Camera       | `resolution`   | 1280×720   | Capture resolution.                                                        |
| Screen share | `contentHint`  | `"detail"` | Encoder hint. `"detail"` keeps text sharp.                                 |
| Screen share | `maxFramerate` | `1`        | Most frames per second sent.                                               |
| Screen share | `resolution`   | 1280×720   | Largest capture resolution.                                                |

Set them for the session with `video: { camera: {...}, screenShare: {...} }`, or per call with `enableCamera({...})` and `startScreenShare({...})`. Sessions without vision ignore the video.

### Plugins

`session.use(plugin)` adds a plugin, such as the on-screen visuals in [`@heygen/liveavatar-visuals`](https://www.npmjs.com/package/@heygen/liveavatar-visuals). A plugin receives messages on its own data-channel topics and is detached when the session stops. Add it before or after `start()`.

```typescript
import { HyperFramesVisuals } from "@heygen/liveavatar-visuals";

session.use(
  new HyperFramesVisuals({ stage: document.getElementById("avatar-stage")! }),
);
await session.start();
```

## License

LiveAvatar Web SDK is licensed under the MIT License.

Please refer to the LICENSE file for more information.
