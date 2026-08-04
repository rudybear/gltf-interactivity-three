# Integration notes: embedding @gltfi/runtime in three.js

This is the friction report for `@gltfi/three-adapter` — the running record of
what it actually took to host the `@gltfi` KHR_interactivity interpreter
inside a real third-party engine (three.js), instead of the reference viewer
it shipped alongside. See `~/.claude/plans/shimmering-tinkering-puzzle.md`
for the approved plan this repo implements.

Status: **M0+M1 complete** (workspace bootstrap, vendoring, fetch-assets, CI
skeleton, adapter core — glb/tables/router/adapter/host/picking/diagnostics/
testing/plugin — vitest, node smoke). M2 (demo app), M3 (conformance gate),
and M4 (polish + this document's verdict) have not started.

## Verdict (TBD — M4)

Fill in once the M2 demo, M3 conformance subset, and M4 nice-to-have pass
have all landed. Empty on purpose — a verdict written from M1 alone would be
guessing at the two hardest questions (does the pointer-router's must-have
family set actually cover the corpus at runtime with real rendering, and does
the conformance subset stay green through this adapter) before either has
been checked even once.

| Metric | Value |
|---|---|
| Time-to-first-triangle | TBD-M4 |
| Adapter LOC (`packages/adapter/src`) | TBD-M4 |
| `as any` count in adapter source | TBD-M4 |
| Unhandled-pointer count (across the 13 showcase Models, real GLTFLoader run) | TBD-M4 |
| Conformance subset pass rate | TBD-M4 |
| Recommendation (ship as-is / needs upstream fixes first / not viable) | TBD-M4 |

## Friction log

| # | What | Severity | Workaround (this repo) | Proposed upstream fix |
|---|---|---|---|---|
| F1 | `@gltfi/runtime`'s `package.json` declares a dependency on `@gltfi/gltf` that its own source never imports (grepped `packages/runtime/src/*.ts` in the monorepo — zero `@gltfi/gltf` imports). | Low | Vendor `@gltfi/gltf`'s tarball anyway, purely so pnpm's dependency resolution has something to point the override at (`scripts/refresh-vendor.mjs` packs and copies all three unconditionally). Nothing in this repo imports `@gltfi/gltf` directly. | Drop the dead dependency from `@gltfi/runtime`'s `package.json`. |
| F2 | `sentEvents`/`eventDefaults` (needed to drive the KHR_interactivity conformance judge protocol — see `packages/conformance/src/protocol.ts`'s `judgeTest`) are not part of `InteractivityRuntime`'s public API. `packages/conformance/src/interp-adapter.ts` reaches them via `runtime.eventPayloads`/`runtime.graph.events` on the *internal* `RuntimeGraph`, one level below the class that's actually exported. | Medium | `testing.ts`'s `engineLikeFromHost` does the same reach, `(host as any).runtime...`, mapped field-for-field from `interp-adapter.ts`. See F2-extra below — this repo's own host wrapper makes the reach worse, not just equally bad. | Add `sentEvents`/`eventDefaults` (or the whole `EngineLike` surface) to `InteractivityRuntime`'s public API, so conformance-style harnesses don't need a private-field reach at all. |
| F3 | `SceneAdapter`'s type declares `setNodeVisibility`/`setNodeSelectable`/`setNodeHoverable`, but grepping `packages/runtime/src/host.ts` shows no call site for any of the three — `KHR_node_visibility`/`selectability`/`hoverability` only ever reach a host as `/nodes/{N}/extensions/...` pointer strings through `applyPointer`. | Low | Implemented all three in `ThreeSceneAdapter` anyway (equivalent logic to the corresponding pointer-router rows), so the class is an honest, complete `SceneAdapter` rather than one with three silently-dead methods of its own — but every code path that matters goes through `applyPointer`. | Either wire the three methods up as an alternate dispatch path, or remove them from the `SceneAdapter` type entirely so implementers don't wonder whether they're expected to do anything. |
| F4 | Nothing documents which JS representation a "bool"-typed pointer-set value arrives in. `handlePointerSet`'s `pointerValueMatchesType` check tolerates a numeric `0`/`1` standing in for a boolean (a numeric-typed graph value fed into a bool-typed pointer slot doesn't get rejected), so a real `SceneAdapter` cannot assume `typeof value === "boolean"`. | Medium | Every bool-family router row (`visible`/`selectable`/`hoverable`) goes through `pointer-router.ts`'s `toBool()`, which treats `true`/`false`, `0`/`1`, and array-wrapped forms of either identically. Covered by `pointer-router.test.ts`'s "tolerates 0/1 numbers" case. | Document the bool-pointer value contract explicitly (ideally: always coerce to real `true`/`false` before calling `onPointerSet`, so hosts don't each need their own `toBool`). |
| F5 | `setActiveCamera` exists on `InteractivityRuntime` but is never called by the reference viewer — `activeCameraPosition`/`activeCameraRotation` read back as `NaN` unless a host explicitly wires it. `queueEvent`'s `InteractivityEvent` union (`pointermove`/`pointerdown`/`pointerup`) is likewise unwired by the reference viewer and undocumented beyond its own type shape. | Medium | `host.ts`'s `tick(dt)` calls `setActiveCamera` every frame when a `camera` option is provided, before advancing time (see that method's doc comment for the ordering rationale). `queueEvent` is exposed 1:1 on `ThreeInteractivityHost` for callers that want pointer-move/down/up event semantics, undocumented beyond porting the type through — no showcase Model in this repo's must-have set actually exercises it, so it is untested here. | Document `setActiveCamera`'s call-ordering contract (before or after `tick`'s own `advanceTime`?) and give `queueEvent`'s three event kinds real usage guidance/examples somewhere other than the type definition. |
| F6 | The pointer-path "taxonomy" (which families exist, which segments are template params, what a resolved pointer string looks like) only exists as implementation detail inside `packages/runtime/src/interpreter.ts` (`extractPointerParams`/`buildEffectivePointer`/`setPointerValue`) — there is no engine-agnostic, importable list of "the pointer families KHR_interactivity + these extensions can produce." This repo's `pointer-router.ts` family list was reverse-engineered by scanning all 13 showcase Models' compiled graphs for `pointer/set` nodes (see this repo's own build history) rather than read off a spec artifact. | Medium | Documented derivation lives in `pointer-router.ts`'s own comments; the 13-Model scan is not itself checked into this repo (was a one-off `node -e` investigation), so a future contributor extending the router has no artifact to extend from except re-scanning the corpus themselves. | Extract the pointer-path grammar (family list + template-param kinds) into a small, engine-agnostic, published table upstream — this is exactly the kind of thing that should not need re-deriving per embedding host. |
| F7 | The `@gltfi/*` packages are not published to npm (blocked on `npm login` for the `rudybear` account) and ship no `exports` map beyond `"."` + (for `@gltfi/runtime`) `"./node"`. | Low (workaround is solid, just brittle to drift) | `vendor/gltfi-{kernel,runtime,gltf}-0.0.1.tgz` + `pnpm-workspace.yaml`'s `overrides` (pattern proven in `gltf-interactivity-vscode`). `scripts/refresh-vendor.mjs` re-derives the tarballs from the sibling monorepo checkout on demand — but there is no automated drift detection between "vendor/ tarballs" and "current monorepo `packages/{kernel,runtime,gltf}/src`" short of re-running that script and diffing. | Publish to npm once account access is unblocked; add richer `exports` maps (subpath exports for anything currently reached via internal-field hacks, see F2). |
| F8 | `packages/conformance/src/protocol.ts`'s `judgeTest` (the actual pass/fail oracle for the KHR_interactivity conformance corpus) is not published or exported from any `@gltfi/*` package — it exists only inside the monorepo's own `packages/conformance` workspace package, which is never built to a tarball. | Low (deferred to M3) | Not yet addressed — M3 plans to copy `protocol.ts` verbatim into `tests/conformance/` with a provenance header, per the plan. | Publish `@gltfi/conformance` (or at least its `protocol.ts`/`interp-adapter.ts`-equivalent surface) so downstream engines can run the judge without vendoring source files by hand. |

### Additional findings (beyond F1-F8, surfaced during M1 implementation)

| # | What | Notes |
|---|---|---|
| A1 | three@0.185.0 ships **zero `.d.ts` files** for `examples/jsm/*` (JSDoc-only source, no bundled declarations — confirmed by `find`ing the extracted npm tarball), and the core package itself has no top-level `"types"` field in `package.json` either. Strict TypeScript (`noImplicitAny`) cannot import `"three"` or `"three/examples/jsm/loaders/GLTFLoader.js"` without types from somewhere. | Added `@types/three@0.185.3` (closest available patch to the pinned `three@0.185.0`) as a devDependency — not called for anywhere in the plan text. `plugin.ts` additionally sidesteps depending on the exact shape of `three/examples/jsm/loaders/GLTFLoader.js`'s types entirely by duck-typing the one method it calls (`GLTFLoader.register()`), so this adapter's own typechecking doesn't depend on `@types/three` covering GLTFLoader's addon types correctly. |
| A2 | The plan's exploration notes state extensionsRequired entries with no matching plugin cause a hard failure ("extensionsRequired hard-fail... verify early" in the plan's Risks section). Reading three@0.185.0's actual `GLTFLoader.js` `parse()` (the `switch (extensionName)` block handling `extensionsUsed`) shows the unrecognized-and-required case only produces `console.warn(...)`, never a thrown error or rejected promise. | Named stub plugins for `KHR_node_visibility`/`selectability`/`hoverability` are still implemented exactly as planned (`plugin.ts`) — they're free, keep the loader's own `plugins[name] !== undefined` bookkeeping honest, and would matter immediately if a future three.js version tightens this to a real throw — but the specific "hard-fail" premise did not reproduce against the pinned version. |
| A3 | The plan's exploration notes state three.js's GLTFLoader negates `KHR_texture_transform`'s rotation sign on load ("texture rotation sign negated by loader (mirror on write)"). Reading three@0.185.0's actual `GLTFTextureTransformExtension.extendTexture` shows a direct, unnegated assignment: `texture.rotation = transform.rotation`. | `pointer-router.ts`'s rotation row mirrors the **verified** behavior (no negation), not the plan's predicted one. None of the 13 showcase Models' compiled graphs actually contain a `pointer/set` node targeting texture rotation (only `offset`/`scale`, exercised by Calculator) — so in practice this row is exercised only by `pointer-router.test.ts`, not yet by any real asset. Worth re-checking if/when a Model that does use it surfaces in M3's broader conformance subset. |
| A4 | `THREE.Raycaster.intersectObject(root, true)` does **not** consult `Object3D.visible` at all (confirmed by reading `Raycaster.js`'s internal `intersect()` — it recurses into every child regardless of visibility). The plan's claim that "`Object3D.visible` matches `KHR_node_visibility` semantics 1:1" is true for *rendering*, but picking eligibility needed its own explicit ancestor-visibility walk (`picking.ts`'s `isEffectivelyVisible`) — relying on the raycast call alone to have filtered invisible geometry would silently let a host pick/hover/select through a KHR_node_visibility-hidden node. | Handled in `picking.ts`. Flagged here because it's an easy trap for anyone assuming "visible" is free just because rendering already gets it right. |
| A5 | `Material.needsUpdate` is a **write-only** trigger property in three.js — assigning `true` bumps an internal `.version` counter; reading `needsUpdate` back is always `undefined`. Not adapter-facing (the router only ever *writes* it), but tripped up this repo's own test suite once (`pointer-router.test.ts`'s "one-time transparent flip" case originally asserted `expect(mat.needsUpdate).toBe(false)`, which is not a meaningful assertion against a write-only property — fixed to assert `.version` didn't advance on the second write instead). | Documented here purely so a future contributor debugging "why did my diagnostics/needsUpdate assertion fail" doesn't lose the same twenty minutes. |

## Feed-back-upstream checklist

Actionable items for the `gltf-interactivity` monorepo, derived from the
friction log above. None of these have been filed/actioned yet — this repo's
mandate is battle-testing + reporting, not fixing the monorepo (separately
gated per the plan).

- [ ] F1: drop `@gltfi/runtime`'s dead `@gltfi/gltf` dependency.
- [ ] F2: promote `sentEvents`/`eventDefaults` (or the full `EngineLike` shape) onto `InteractivityRuntime`'s public API.
- [ ] F3: either wire up `SceneAdapter.setNodeVisibility/setNodeSelectable/setNodeHoverable`, or remove them from the type.
- [ ] F4: document the bool-pointer value contract (real boolean vs. tolerated 0/1) explicitly, ideally by normalizing before `onPointerSet` fires.
- [ ] F5: document `setActiveCamera`'s call-ordering contract relative to `tick`; add usage guidance for `queueEvent`'s event kinds.
- [ ] F6: publish an engine-agnostic pointer-path family/grammar table instead of leaving it as `interpreter.ts` implementation detail.
- [ ] F7: unblock npm publish for `@gltfi/*`; add richer subpath `exports` maps.
- [ ] F8: publish `@gltfi/conformance`'s judge protocol (`protocol.ts` + an `interp-adapter.ts`-equivalent) as a consumable package.
- [ ] A2: re-verify the extensionsRequired hard-fail claim against the three.js version actually used at the time of any future fix, in case a later three.js release does tighten this.
- [ ] A3: re-verify the KHR_texture_transform rotation-sign claim once a real showcase/conformance asset exercises that pointer family.
