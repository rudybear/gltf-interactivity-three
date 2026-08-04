# Conformance subset — what's excluded, and why

`subset.json` has 88 entries: 86 drawn from the corpus's 145 index-listed
tests (29 from `test-index.json` + 57 of `mathtests-index.json`'s 116),
PLUS the 2 `UserInteractions/*` tests that have no entry in either index
file at all (see that section below for how those 2 are resolved/driven —
they're not part of the 145 the two index files enumerate). This document
records what was left out of the index-listed 145 and the reasoning, per
the M3/M4 gates in `~/.claude/plans/shimmering-tinkering-puzzle.md`.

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

### `UserInteractions/` (eventOnSelect, eventOnHover — 2 tests) — IMPLEMENTED at M4

Not in `test-index.json` at all (confirmed: the corpus's own index omits
`UserInteractions/`), so `loadTestAssets()` never sees them — they remain
structurally absent from the two index files, not merely unlisted in
`subset.json`. These tests model live user-gesture-driven selection/hover
(`event/onSelect`, `event/onHoverIn`/`event/onHoverOut` graph nodes); the
reference viewer and the monorepo's `run-interp`/`run-compiled` runners
don't exercise them either (no "click" to synthesize from a static test-Json
file, unless something goes looking for one — see below).

**M4 stretch, implemented**: the corpus ships its own answer for how an
automated runner should handle these — see
`external/glTF-Test-Assets-Interactivity/Tests/Interactivity/UserInteractions/README.md`'s
"How to run these automatically" section, which documents a
`requiredInteractions` array on each test-Json oracle
(`{ type: "select" | "hover", expectation: "mustFire" | "mustNotFire",
targetNodeId }`) specifically for this, plus a suggested flow: run
`event/onStart`, synthesize every `mustFire` gesture early in the ~20s
interaction window, leave `mustNotFire` targets untouched, tick to the
deadline, then read the same success-variable protocol every other test
uses. This repo's implementation follows that flow almost verbatim:

- `tests/conformance/assets.ts`'s `loadUserInteractionAssets`/
  `isUserInteractionTestName` resolve the 2 tests by their known, fixed
  on-disk layout (no index file involved) rather than
  `loadTestAssets`/`loadTestAssetsByName`'s index-driven lookup.
- `apps/demo/src/conformance.ts`'s `judgeInteractionTest` is a **local fork**
  of `protocol.ts`'s `judgeTest` (not an edit to the vendored file itself —
  that would break its verbatim-upstream provenance guarantee, see that
  file's own header) with exactly one insertion point: right after
  `engine.start()`, every `mustFire` `requiredInteractions` entry gets
  synthesized via the real `ThreeInteractivityHost` (`host.select(...)` for
  `"select"`, `host.hover(nodeId)` immediately followed by `host.hover(-1)`
  for `"hover"` — an in-then-out pair, since `eventOnHover`'s oracle needs
  both `event/onHoverIn` AND `event/onHoverOut` to fire). Everything else —
  duration computation, the `advance()` loop, the subTest pass/fail check —
  is an unmodified copy of `judgeTest`'s own body.
- `runInteractionTest(glbB64, testJsonString)` is `runTest`'s sibling,
  exposed on `window.__conformance` alongside it, driving
  `judgeInteractionTest` instead of `judgeTest`.
- `tests/conformance/run.mjs` resolves `subset.json` entries through
  `isUserInteractionTestName` and calls `window.__conformance.runInteractionTest`
  for the 2 UserInteractions names, `.runTest` for everything else.

Both tests are now IN `subset.json` (88 total: the previous 86 + these 2)
and pass — see `reports/conformance-three.json` (regenerate via
`pnpm conformance`) for the current run. `ThreeInteractivityHost.select()`/
`.hover()` (see `packages/adapter/src/host.ts`, also exercised by
`apps/demo/src/conformance.ts`'s `smokeTrafficLight()`/`demo-smoke.mjs`)
already proved the programmatic selection path works end-to-end before this
milestone; this closes the loop by proving it against the corpus's own
purpose-built oracle for exactly this scenario, not just an ad hoc smoke
check.
