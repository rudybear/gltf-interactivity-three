# Conformance subset — what's excluded, and why

`subset.json` is 86 of the corpus's 145 tests (29 from `test-index.json` +
57 from `mathtests-index.json`, out of that file's 116). This document
records what was left out and the reasoning, per the M3 gate in
`~/.claude/plans/shimmering-tinkering-puzzle.md`.

## What's included

**All 29 non-math tests** in `test-index.json` — this is a superset of the
plan's literal "ALL of pointer/, event/, variable/, animation/, flow/
categories + type/ basics": those five named categories plus `type/`,
`prerequisites/`, `ref/`, and `Extras/` together make up the *entire*
non-math index (29 entries total), so including "all of it" rather than
hand-picking the five named categories costs four extra tests
(`prerequisites/Tests_required_operations`, `ref/eq`,
`Extras/Loop_in_Loop_Tests`, `Extras/Matrix_Updates`) for materially better
graph/event/pointer-plumbing coverage — `Extras/*` in particular exercises
nested-loop and cross-node-matrix-update combinations that the individually
tested `flow/*` cases don't reach in combination.

**57 of 116 `math/` tests** — one to a few representatives per operator
family (arithmetic, comparison, bitwise, rounding/clamping, power/log,
trig, vector, matrix, quaternion, plus constants/select/switch/random/
transform), not an exhaustive sweep. See `tests/conformance/subset.json`
for the exact list.

Note on sizing: the plan's Conformance-gate section describes this as
"~10 representative math/ + type/ basics," which undershoots the ~60-90
overall target once you account for the non-math index only having 29
entries total (29 + 10 = 39, well under 60). The Locked-Decisions table
elsewhere in the plan states the actual test bar as "~60-90 of 145," which
this document treats as authoritative for sizing — so the math sample here
is wider than "~10" (57, chosen for family breadth, not exhaustiveness) to
land the subset at 86, inside that range, while remaining a genuine sample
rather than the full 116.

## What's excluded, and why

### Math bulk (59 of 116 `math/` tests)

Excluded from this repo's gate, not from conformance validation generally:
every one of these 116 math tests already runs green through the
interpreter itself via the sibling monorepo's `pnpm --filter @gltfi/conformance
run-interp` (all 145 tests, "All 145 tests passed."). `math/*` operator
nodes are pure value computation — they do not touch `SceneAdapter` at all
(no pointer writes, no node/material/texture state), so they cannot exercise
anything specific to this repo's three.js adapter. The 57 included here
exist to catch a *systemic* interpreter-wiring bug (e.g. a bad
`getVariableByIndex`/`Value` bridge in `apps/demo/src/conformance.ts`'s
`toProtocolEngine`, or a `host.start()`/`advance()` ordering issue — see the
plan's M3 cross-check) that would show up identically across every math
test; running all 116 would not find anything the first ~50 wouldn't.

### `UserInteractions/` (eventOnSelect, eventOnHover — 2 tests)

Not in `test-index.json` at all (confirmed: the corpus's own index omits
`UserInteractions/`), so `loadTestAssets()` never sees them regardless of
`subset.json`'s contents — they are excluded structurally, not by choice of
name list. These tests model live user-gesture-driven selection/hover
(`event/onSelect`, `event/onHover` graph nodes), which the corpus's own
`judgeTest` oracle protocol assumes get driven externally rather than by
`entryPoints`-only replay; the reference viewer and the monorepo's
`run-interp`/`run-compiled` runners don't exercise them either (same
reason — there's no "click" to synthesize from a static test-Json file).

`ThreeInteractivityHost.select()` (see `packages/adapter/src/host.ts`,
exercised today by `apps/demo/src/conformance.ts`'s
`smokeTrafficLight()` / `demo-smoke.mjs`) already proves the programmatic
selection path works end-to-end (real `GLTFLoader.parse` → host →
`ThreeSceneAdapter` → material-color pointer write). **M4 stretch**: read
each `UserInteractions/*/test-Json/*.json`'s oracle `entryPoints` /
`event/onSelect` `nodeIndex` configuration (same field
`apps/demo/src/conformance.ts`'s `findOnSelectTargets` already parses for
`smokeTrafficLight`), drive it via `host.select(nodeIndex, hitPoint)` /
an equivalent `host.hover(...)` call before `judgeTest`'s `advance()` loop
runs, and fold the two tests into `subset.json` once that driver exists.
Not attempted in M3 — `judgeTest`'s `EngineLike` protocol has no hook for
"synthesize a user gesture," so wiring this in requires either forking
`judgeTest` locally or pre-driving selection before `makeEngine()`'s
`engine.start()`, both of which are real design decisions deferred to M4
rather than something to rush into this milestone.
