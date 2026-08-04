# gltf-interactivity-three

A three.js host adapter for [`@gltfi/runtime`](https://github.com/rudybear/gltf-interactivity)'s
`KHR_interactivity` interpreter — the battle-test question this repo answers
is: *is the `@gltfi` interpreter easy to embed in a real third-party engine?*
No three.js `KHR_interactivity` implementation exists yet (Khronos'
ratification announcement cites Babylon, UX3D, Magic Leap, and Google — no
three.js), so this also fills a real ecosystem gap.

## Status: M2 (demo app)

- **M0 Bootstrap** — done: pnpm workspace, vendored `@gltfi/{kernel,runtime,gltf}`
  tarballs, `scripts/fetch-assets.mjs`, CI skeleton.
- **M1 Adapter core** — done: `packages/adapter` (`@gltfi/three-adapter`) —
  GLB parsing, index tables, pointer router (must-have families), scene
  adapter, host, picking, diagnostics, testing helpers, GLTFLoader plugin
  registration. Loader-free vitest suite + a headless (no three.js, no
  renderer) node smoke test against a real showcase asset.
- **M2 Demo app** — done: `apps/demo` (Vite + `@gltfi/three-adapter`) — see
  [Demo app](#demo-app) below.
- **M3 Conformance gate**, **M4 Polish + report** — not started. (M2 already
  ports the judge protocol itself — `tests/conformance/protocol.ts` — and
  wires a full in-page `runTest()`; M3 adds the node-side runner, subset,
  and exclusions on top.)

See [`INTEGRATION-NOTES.md`](./INTEGRATION-NOTES.md) for the running friction
report (what's awkward about embedding `@gltfi/runtime`, what this repo
worked around, and what should change upstream).

## Dev quickstart

Requires the sibling monorepo checked out at `../gltf-interactivity` (used
only by `refresh:vendor`; the vendored tarballs under `vendor/` are checked
into this repo, so a normal `pnpm install` does not need it).

```bash
pnpm install
pnpm fetch:assets    # clones the KHR_interactivity showcase/conformance corpus into external/
pnpm build           # tsc -b the adapter package + typecheck/build apps/demo
pnpm test            # vitest — loader-free, hand-built IndexTables over real three.js objects
pnpm smoke           # headless node smoke test: GLB -> interpreter -> recording adapter, no three.js
pnpm sync:models     # copies the 13 showcase Models' GLBs into apps/demo/public/models/ (gitignored)
pnpm demo            # vite dev server for apps/demo (gallery mode at /, conformance mode at /?conformance=1)
pnpm demo:build      # typecheck + vite build apps/demo
pnpm demo:smoke      # puppeteer smoke test — see "Demo app" below
```

To refresh the vendored `@gltfi/*` tarballs from the sibling monorepo after
it changes:

```bash
pnpm refresh:vendor
pnpm install
```

## Demo app

`apps/demo` (Vite + vanilla TypeScript, `three@0.185.0` exact) has two modes,
switched by URL param:

- **Gallery mode** (default, `/`) — a dropdown over the 13
  `glTF-Test-Assets-Interactivity` showcase Models
  (`apps/demo/src/models.ts`), rendered with `WebGPURenderer` from
  `three/webgpu` (automatic WebGL2 fallback when WebGPU isn't available —
  add `?webgl=1` to force the WebGL2 backend explicitly), OrbitControls, and
  hemisphere+directional lighting (several showcase Models ship with no
  lights of their own). Per-model load flow: `fetch` the GLB
  ArrayBuffer → `GLTFLoader.parse` with `registerInteractivity` registered →
  `new ThreeInteractivityHost({gltf, tables, glbBuffer, camera})` →
  `Picker` (click-select / hover) → `host.start()` → an `requestAnimationFrame`
  loop calling `host.tick(dt)` each frame. The **"Interactivity engine"**
  checkbox toggles interactivity on/off; toggling (or switching models)
  disposes the current model's GPU resources and the host, then does a full
  reload — a clean state reset rather than trying to patch live state. A
  semi-transparent diagnostics overlay shows the current model, active
  renderer backend, a rolling-average `host.tick()` cost, the hovered/selected
  node name, and any **unhandled pointer families** live from
  `host.diagnostics()` (see `packages/adapter/src/diagnostics.ts`) — empty
  across all 13 showcase Models as of M2 (see `INTEGRATION-NOTES.md`'s
  verdict section once M4 fills it in for the authoritative count).
- **Conformance mode** (`/?conformance=1`) — renderer-less: no
  `WebGPURenderer`/`WebGLRenderer`, no `requestAnimationFrame` loop, just a
  bare `THREE.Scene`. Exposes `window.__conformance = { runTest, smokeTrafficLight }`:
  - `runTest(glbBase64, testJsonString)` decodes the GLB, `GLTFLoader.parse`s
    it (fresh loader per call), builds a real `ThreeInteractivityHost`, and
    runs `judgeTest` (`tests/conformance/protocol.ts` — copied verbatim from
    the sibling monorepo's `packages/conformance/src/protocol.ts`, provenance
    header + a locally-declared `EngineLike` in place of the unpublished
    `@gltfi/runtime-lib` import — see that file's header and
    `INTEGRATION-NOTES.md`'s F8) **in-page**, since `judgeTest` is
    synchronous. Returns `{ ok, failures, unhandledPointers }`. M3 will add
    the node-side runner that drives this over the whole conformance subset;
    M2 only ships the page side.
  - `smokeTrafficLight()` is the GPU-free self-check
    `scripts/demo-smoke.mjs` drives: loads `/models/TrafficLight.glb`,
    finds its `event/onSelect` target node(s) straight from the graph JSON,
    calls `host.select(...)`, ticks 2 simulated seconds, and asserts a
    tracked material's color actually changed — with zero console errors
    captured along the way.

### Manual checklist (6-model smoke pass, real rendering)

Run `pnpm sync:models && pnpm demo`, open the dropdown, and confirm:

- [ ] **TrafficLight** — clicking a light head cycles its color (repeated
      clicks advance through the sequence); the overlay's "Selected" field
      updates to the clicked node's name.
- [ ] **Ghost** — hovering the ghost triggers its hover animation; watch the
      diagnostics overlay's tick-time stay low and stable while it plays.
- [ ] **WhackAMole** — the model's 21 animation clips (driven by
      `animation/start`/`stop`/`stopAt` pointer bursts, NOT a `THREE.AnimationMixer`
      — see `packages/adapter/src/host.ts`'s header comment on why) play as
      moles pop up/down without visibly stalling or desyncing.
- [ ] **Puzzle** (`PlaceOnClickPuzzle.glb`) — clicking placement targets
      shows correct event bubbling/`stopPropagation` behavior (a click on a
      piece doesn't also fire its ancestor's handler) and visibility toggles
      (placed pieces disappear/appear) via `KHR_node_visibility`.
- [ ] **Calculator** — pressing digit buttons updates the display via
      `KHR_texture_transform` offset writes on `baseColorTexture` (the
      pointer-router's texture-clone-on-first-write path,
      `packages/adapter/src/tables.ts`'s `getOrCloneTextureForWrite`).
- [ ] **Flocking** — with ~50+ interactive nodes ticking every frame, the
      overlay's `tick() avg` readout stays reasonable (sub-millisecond to
      low-single-digit ms on typical hardware) — this is the corpus's best
      stress test for the pointer-router's per-frame write volume.

Screenshots: TBD.

## Repo layout

```
packages/adapter/         @gltfi/three-adapter — src/{index,plugin,tables,pointer-router,adapter,host,picking,glb,diagnostics,testing}.ts
apps/demo/                 Vite demo app — gallery mode + ?conformance=1 mode (src/{main,gallery,conformance,models,scene-utils,diagnostics-overlay}.ts)
tests/conformance/         protocol.ts (judgeTest, vendored verbatim — see its own header); M3 adds the node runner + subset here
vendor/                    vendored @gltfi/{kernel,runtime,gltf} tarballs (checked in)
scripts/                   fetch-assets.mjs, refresh-vendor.mjs, smoke-host.mjs, sync-demo-models.mjs, demo-smoke.mjs
external/                  gitignored KHR_interactivity corpus (fetch-assets.mjs target)
.github/workflows/ci.yml   install -> fetch:assets -> build -> test -> smoke -> sync:models -> demo:build -> demo:smoke
```

## License

MIT — see [`LICENSE`](./LICENSE).
