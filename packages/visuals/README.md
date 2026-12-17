# @heygen/liveavatar-visuals

Visual Packs for LiveAvatar: the `HyperFramesVisuals` session plugin, the template loader, the
in-frame visuals runtime, and the pack compiler (`@heygen/liveavatar-visuals/compiler`).

> **Experimental.** The plugin API and the Visual Pack format may change in any 0.0.x release.

## Installation

```bash
npm install @heygen/liveavatar-visuals @heygen/liveavatar-web-sdk @hyperframes/player
```

Needs `@heygen/liveavatar-web-sdk` 0.0.24 or later (for `session.use()`).

## Usage

Add the plugin to a session that was started with a Visual Pack. It loads the session's pack by
itself and shows each card when the agent cues it, over the avatar's video.

```typescript
import { LiveAvatarSession } from "@heygen/liveavatar-web-sdk";
import { HyperFramesVisuals } from "@heygen/liveavatar-visuals";

const session = new LiveAvatarSession(sessionToken);
const visuals = new HyperFramesVisuals({
  stage: document.getElementById("avatar-stage")!, // the element that holds the avatar video
  onLog: (entry) => console.log(entry), // prepare / show / hide / failed, per card
});
session.use(visuals);
await session.start();

// Show a card from the page instead (for example in a LITE session):
await visuals.show("plan_pro");
```

## When a card clears

Once shown, a card stays until its clear rule fires, another card replaces it, or it is hidden
(the agent's `<hide/>`, `visuals.hide()`, or an agent reply with no card). The rule is part of the
pack: a default in `pack.json` (`"clear"`) and, optionally, one per card in `cards.json`.

| `clear`                              | The card clears                                       |
| ------------------------------------ | ----------------------------------------------------- |
| `{ "after": "silence", "ms": 3000 }` | after `ms` with nobody speaking (the default)         |
| `{ "after": "reply", "ms": 0 }`      | `ms` after the avatar finishes its reply              |
| `{ "after": "shown", "ms": 8000 }`   | `ms` after it appears                                 |
| `{ "after": "never" }`               | only when replaced or hidden (the behaviour of 0.0.1) |

`silence` takes `ms` from 2500 (an avatar's speech can pause that long mid-reply). In a FULL
session the agent marks where each reply ends, so a pause mid-reply doesn't count as the end; in
LITE, the reply ends at the avatar's `avatar.speak_ended`. The plugin plays the card's exit and
logs `hidden` with the rule as `detail`.

The rule also applies to cards the page shows with `visuals.show()`: with the default, such a
card goes after 3 s of silence. A `reply` card shown while the avatar is silent stays until the
avatar finishes its next reply.

## Where a card goes

Cards keep clear of the avatar's head and shoulders and of the page's own controls. The session's
pack bundle says where the avatar's face is, so a card goes in the empty part of the frame even
when the avatar sits to one side. Pass `stage: { stage, face }` to set the face yourself, and
`stage: { stage, avoid }` (elements or boxes) for controls drawn over the video.

## Host page requirements

Each template runs as `srcdoc` in a sandboxed `hyperframes-player` frame (opaque origin, no
`allow-same-origin`; the plugin refuses to load a template otherwise). The frame carries its own
CSP, but a `srcdoc` frame also inherits the host page's Content Security Policy, and both apply.
If the host page sets a CSP:

- `script-src` must allow the frame's inline scripts (GSAP, the visuals runtime and the
  template's timeline). A nonce- or hash-only `script-src` blocks them.
- `img-src` and `font-src` must allow `data:`, since a pack's images and fonts are inlined as
  `data:` URLs.

Otherwise the templates never become ready: each one times out (30 s) and its cards fail to
show, logged as `failed`.
