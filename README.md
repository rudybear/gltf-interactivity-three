# gltf-interactivity-three

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

A three.js host adapter for [`@gltfi/runtime`](https://github.com/rudybear/gltf-interactivity)'s
`KHR_interactivity` interpreter — the battle-test question this repo answers
is: *is the `@gltfi` interpreter easy to embed in a real third-party engine?*
No three.js `KHR_interactivity` implementation exists yet (Khronos'
ratification announcement cites Babylon, UX3D, Magic Leap, and Google — no
three.js), so this also fills a real ecosystem gap.

**Status: M0–M4 complete.** Adapter core, demo app, conformance gate, and
the nice-to-have router expansion are all done — see
[`INTEGRATION-NOTES.md`](./INTEGRATION-NOTES.md) for the full friction
report and verdict (recommendation: **ship as-is**).

## Features

- **`@gltfi/three-adapter`** (`packages/adapter`) — a `SceneAdapter`
  implementation binding `@gltfi/runtime`'s `KHR_interactivity` interpreter
  to a real three.js scene graph produced by `GLTFLoader`:
  - Node TRS (translation/rotation/scale/matrix-decompose), morph weights
    (whole-array and single-index), `KHR_node_visibility`/`selectability`/
    `hoverability`.
  - Full PBR material factors (`baseColorFactor`, `metallicFactor`,
    `roughnessFactor`, `emissiveFactor`, `normalTexture.scale`,
    `occlusionTexture.strength`, `alphaCutoff`) plus
    `KHR_materials_{emissive_strength,clearcoat,sheen,transmission,ior,specular}`
    factors on `MeshPhysicalMaterial`.
  - `KHR_texture_transform` (offset/scale/rotation) across every texture
    info the sibling monorepo's reference `RenderScene` supports
    (`baseColorTexture`, `metallicRoughnessTexture`, `normalTexture`,
    `occlusionTexture`, `emissiveTexture`, clearcoat's 3 textures, sheen's
    2 textures) — including the metallic/roughness dual-slot clone-sharing
    case (see `INTEGRATION-NOTES.md`'s A11).
  - `KHR_lights_punctual` (color/intensity/range/spot cone angles), resolved
    from `parser.json` node extensions into a `lightsByIndex` table.
  - A `Picker` (raycast → nearest glTF-node ancestor → visibility +
    selectability/hoverability eligibility filter → `host.select`/`.hover`)
    and a `DiagnosticsRecorder` that surfaces every unhandled pointer family
    instead of silently dropping it.
  - Every unmapped-by-design family (`KHR_materials_iridescence`/
    `anisotropy`/`volume`/`dispersion`, and texture-transform slots beyond
    the reference `RenderScene`'s own coverage) is documented, not just
    silently absent — see `INTEGRATION-NOTES.md`'s "Unmapped by design"
    section.
- **`apps/demo`** — a Vite + vanilla-TypeScript demo: a gallery over all 13
  `glTF-Test-Assets-Interactivity` showcase Models with a real
  `WebGPURenderer` (auto WebGL2 fallback), click/hover picking, and a live
  diagnostics overlay, plus a renderer-less `?conformance=1` mode that runs
  the actual KHR_interactivity conformance judge in-page.
- **Conformance gate** — 88/88 (100%) of a representative subset of the
  official KHR_interactivity conformance corpus passes running *through
  this adapter* (real `GLTFLoader.parse` → host → adapter pointer writes →
  judge), including the `UserInteractions/eventOnSelect`/`eventOnHover`
  gesture-driven tests via a programmatic interaction-injection driver (see
  [Conformance](#conformance) below).

## Dev quickstart

Requires the sibling monorepo checked out at `../gltf-interactivity` (used
only by `refresh:vendor`; the vendored tarballs under `vendor/` are checked
into this repo, so a normal `pnpm install` does not need it).

```bash
pnpm install
pnpm fetch:assets    # clones the KHR_interactivity showcase/conformance corpus into external/
pnpm build           # tsc -b the adapter package + typecheck/build apps/demo
pnpm test            # vitest — loader-free, hand-built IndexTables/Light over real three.js objects (55 tests)
pnpm smoke           # headless node smoke test: GLB -> interpreter -> recording adapter, no three.js
pnpm sync:models     # copies the 13 showcase Models' GLBs into apps/demo/public/models/ (gitignored)
pnpm demo            # vite dev server for apps/demo (gallery mode at /, conformance mode at /?conformance=1)
pnpm demo:build      # typecheck + vite build apps/demo
pnpm demo:smoke      # puppeteer smoke test — see "Demo app" below
pnpm conformance     # the conformance gate — 88 corpus tests through the real adapter (needs CHROME_PATH/Chrome)
pnpm pointer:sweep   # all-13-Models unhandled-pointer sweep (needs CHROME_PATH/Chrome)
pnpm perf:flocking   # Flocking tick-cost measurement (needs CHROME_PATH/Chrome)
```

`CHROME_PATH` should point at a real Chrome/Chromium binary for the four
puppeteer-driven scripts (`demo:smoke`, `conformance`, `pointer:sweep`,
`perf:flocking`); each also tries the usual `/usr/bin/google-chrome*` /
`/usr/bin/chromium*` paths on its own.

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
  `Picker` (click-select / hover) → `host.start()` → a `requestAnimationFrame`
  loop calling `host.tick(dt)` each frame. The **"Interactivity engine"**
  checkbox toggles interactivity on/off; toggling (or switching models)
  disposes the current model's GPU resources and the host, then does a full
  reload — a clean state reset rather than trying to patch live state. A
  semi-transparent diagnostics overlay shows the current model, active
  renderer backend, a rolling-average `host.tick()` cost, the hovered/selected
  node name, and any **unhandled pointer families** live from
  `host.diagnostics()` (see `packages/adapter/src/diagnostics.ts`) — zero
  across all 13 showcase Models as of M4 (`pnpm pointer:sweep`; see
  `INTEGRATION-NOTES.md`'s verdict for the authoritative count).
- **Conformance mode** (`/?conformance=1`) — renderer-less: no
  `WebGPURenderer`/`WebGLRenderer`, no `requestAnimationFrame` loop, just a
  bare `THREE.Scene`. Exposes
  `window.__conformance = { runTest, runInteractionTest, smokeTrafficLight, perfFlocking, sweepUnhandledPointers }`:
  - `runTest(glbBase64, testJsonString)` decodes the GLB, `GLTFLoader.parse`s
    it (fresh loader per call), builds a real `ThreeInteractivityHost`, and
    runs `judgeTest` (`tests/conformance/protocol.ts` — copied verbatim from
    the sibling monorepo's `packages/conformance/src/protocol.ts`) **in-page**,
    since `judgeTest` is synchronous. Returns `{ ok, failures, unhandledPointers }`.
  - `runInteractionTest(glbBase64, testJsonString)` is `runTest`'s sibling
    for the 2 `UserInteractions/*` tests — see [Conformance](#conformance).
  - `smokeTrafficLight()` is the GPU-free self-check `scripts/demo-smoke.mjs`
    drives: loads `/models/TrafficLight.glb`, finds its `event/onSelect`
    target node(s) straight from the graph JSON, calls `host.select(...)`,
    ticks 2 simulated seconds, and asserts a tracked material's color
    actually changed — with zero console errors captured along the way.
  - `perfFlocking()` and `sweepUnhandledPointers()` back
    `scripts/perf-flocking.mjs` / `scripts/pointer-sweep.mjs` — see
    [Flocking perf note](#flocking-perf-note) and `INTEGRATION-NOTES.md`'s
    verdict, respectively.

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
- [ ] **Flocking** — with 1709 graph nodes ticking every frame, the
      overlay's `tick() avg` readout stays reasonable (measured headless at
      ~10.5ms avg in this sandbox — see [Flocking perf note](#flocking-perf-note);
      expect it to vary with hardware and with real rendering layered on
      top) — this is the corpus's best stress test for the pointer-router's
      per-frame write volume.

Screenshots: TBD.

## Conformance

`pnpm conformance` runs `tests/conformance/run.mjs`: builds `apps/demo`,
serves it statically, opens `?conformance=1` in real headless Chrome, and
drives `window.__conformance.{runTest,runInteractionTest}` once per test
named in `tests/conformance/subset.json` — **88/88 passing (100%), zero
unexpected failures.**

The 88-test subset is: all 29 non-math `test-index.json` tests, 57 of 116
`mathtests-index.json`'s representative math tests, and the 2
`UserInteractions/*` tests (`eventOnSelect`, `eventOnHover`) — the latter
structurally absent from both index files (they model a live user gesture,
not a static oracle) and driven via a purpose-built
`judgeInteractionTest` fork that synthesizes the corpus's own documented
`requiredInteractions` protocol (see
`external/glTF-Test-Assets-Interactivity/Tests/Interactivity/UserInteractions/README.md`'s
"How to run these automatically" section, and
`tests/conformance/EXCLUSIONS.md` for the full writeup). See
`tests/conformance/EXCLUSIONS.md` for exactly what's included/excluded from
the full 145-test corpus and why (short version: the excluded 59 `math/`
tests are pure value computation that never touches `SceneAdapter`, so they
can't exercise anything specific to this adapter — they already pass
through the bare interpreter per the sibling monorepo's own `run-interp`,
cross-checked at `INTEGRATION-NOTES.md`'s A10).

Regenerate the report with `pnpm conformance` (writes
`reports/conformance-three.json`, gitignored).

## Flocking perf note

`Flocking.glb` (1709 `KHR_interactivity` graph nodes — by far the densest of
the 13 showcase Models) was measured headless/renderer-less via
`pnpm perf:flocking`: **avg 10.49ms / min 8.40ms / max 12.40ms per
`host.tick()`** over 600 ticks (10 simulated seconds at a fixed 1/60s step,
10 warm-up ticks excluded). See `INTEGRATION-NOTES.md`'s "Flocking perf
note" section (and its A14 finding) for the full write-up and the
interpretation — regenerate with `pnpm perf:flocking` (writes
`reports/perf-flocking.json`, gitignored); the number is sandbox-CPU-specific,
not necessarily representative of other hardware.

## Repo layout

```
packages/adapter/         @gltfi/three-adapter — src/{index,plugin,tables,pointer-router,adapter,host,picking,glb,diagnostics,testing}.ts
apps/demo/                 Vite demo app — gallery mode + ?conformance=1 mode (src/{main,gallery,conformance,models,scene-utils,diagnostics-overlay}.ts)
tests/conformance/         protocol.ts (judgeTest, vendored verbatim), assets.ts, run.mjs, subset.json, EXCLUSIONS.md
vendor/                    vendored @gltfi/{kernel,runtime,gltf} tarballs (checked in)
scripts/                   fetch-assets.mjs, refresh-vendor.mjs, smoke-host.mjs, sync-demo-models.mjs, demo-smoke.mjs, perf-flocking.mjs, pointer-sweep.mjs
external/                  gitignored KHR_interactivity corpus (fetch-assets.mjs target)
reports/                   gitignored JSON reports from conformance/perf-flocking/pointer-sweep (regenerate on demand)
.github/workflows/ci.yml   install -> fetch:assets -> build -> test -> smoke -> sync:models -> demo:build -> demo:smoke -> conformance -> pointer:sweep -> perf:flocking
```

See [`INTEGRATION-NOTES.md`](./INTEGRATION-NOTES.md) for the full friction
report: what's awkward about embedding `@gltfi/runtime` in a third-party
engine, what this repo worked around, what's deliberately left unmapped and
why, the Flocking perf numbers, and the final verdict (recommendation:
**ship as-is**, friction log filed as a follow-up punch list rather than a
blocker).

## Bundle size

`apps/demo`'s gallery-mode chunk is ~596 KB minified / ~167 KB gzipped
(`three/webgpu` + `GLTFLoader` + `OrbitControls` + `@gltfi/three-adapter`,
all statically imported by `apps/demo/src/gallery.ts`). Conformance mode is
already a separate, much smaller chunk (~6 KB) — `apps/demo/src/main.ts`
dynamically `import()`s whichever mode's module the URL asks for, so a
`?conformance=1` load never pulls in the renderer/gallery code at all, and
vice versa; that boundary is the actual meaningful code-split for this demo
(one mode never needs the other's dependencies).

Further splitting `three/webgpu` itself out of the gallery chunk (e.g. a
second dynamic `import()` inside `gallery.ts`) would not reduce real load
time: `WebGPURenderer` is needed *synchronously* during `initGalleryMode`'s
own setup (before the first frame renders), so an additional import
boundary there would just turn one network round-trip into two sequential
ones for a mode that needs both pieces immediately either way. Given that,
this repo documents the size here rather than adding a code-split that
wouldn't actually improve time-to-interactive — the gallery mode's size is
essentially "three.js + WebGPU renderer + GLTFLoader," which is the
unavoidable cost of what it does.

## License

MIT — see [`LICENSE`](./LICENSE).
