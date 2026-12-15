# @heygen/liveavatar-visuals

Visual Packs for LiveAvatar: the `HyperFramesVisuals` session plugin, the template loader, the
in-frame visuals runtime, and the pack compiler (`@heygen/liveavatar-visuals/compiler`).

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
