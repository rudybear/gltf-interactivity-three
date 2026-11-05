// PROVENANCE: copied verbatim (body unchanged) from the sibling monorepo
// `gltf-interactivity`'s packages/conformance/src/protocol.ts, as of this
// repo's M2 milestone (see ~/.claude/plans/shimmering-tinkering-puzzle.md's
// "Conformance gate" section and INTEGRATION-NOTES.md's F8). That package
// (`@gltfi/conformance`) is not published/vendored — its `judgeTest` is the
// authoritative KHR_interactivity conformance-corpus judge, and this repo's
// M2 demo (apps/demo's `?conformance=1` mode, src/conformance.ts) and M3
// conformance runner both need it. F8's proposed fix is to publish this file
// (or the package it lives in) upstream so downstream engines don't need to
// hand-copy it like this.
//
// The ONE change from the original: `EngineLike` is no longer imported from
// `@gltfi/runtime-lib` (that package isn't vendored here — only
// @gltfi/{kernel,runtime,gltf} are, per pnpm-workspace.yaml's overrides).
// It's declared locally instead, as a structural port of
// packages/runtime-lib/src/engine.ts's own `EngineLike` interface (see that
// file for the original — the shape below is copied field-for-field). Every
// other line, including judgeTest's body, is untouched.
//
// `@gltfi/runtime` (for Value/ValueType) is a *root-level* devDependency
// (package.json), not an apps/demo one, even though apps/demo/src/conformance.ts
// is this file's only importer today — pnpm's strict node_modules layout
// resolves a package import by walking up from the IMPORTING file's own
// directory, and this file lives at the repo root (tests/, not a workspace
// package itself), so it needs @gltfi/runtime reachable from there
// independent of which app/package ends up importing it (M3's tests/conformance/run.mjs
// will be another such importer, also rooted here).
import type { Value, ValueType } from "@gltfi/runtime";

export type SentEvent = { eventIndex: number; externalId?: string; payload: [boolean, number, number, number, ...unknown[]] };

// Local structural port of packages/runtime-lib/src/engine.ts's EngineLike —
// see this file's header comment. Any object shaped like this (this repo's
// own `@gltfi/three-adapter`'s `engineLikeFromHost`, wrapped one extra hop to
// match `getVariableByIndex`'s `Value` return type — see
// apps/demo/src/conformance.ts's `toProtocolEngine`) can drive judgeTest.
export interface EngineLike {
  start(): void;
  advance(dt: number): void;
  getVariableByIndex(index: number): Value;
  readonly variableCount: number;
  readonly sentEvents: readonly SentEvent[];
  readonly time: number;
  readonly eventDefaults: readonly (number | undefined)[];
}

export type TestJson = {
  glbFileName: string;
  name: string;
  tests: Array<{
    name: string;
    entryPoints: Array<{ name: string; nodeId: number; delayedExecutionTime?: number }>;
    subTests: Array<{
      name: string;
      resultVarId: number;
      successResultVarId: number;
      resultVarType: ValueType;
      expectedResultValue: Array<number | boolean>;
    }>;
  }>;
};

export type TestResult = { ok: boolean; failures: string[] };

// Not used by judgeTest's own pass/fail decision (see the note below) but
// ported alongside it — interpreter.ts exports the equivalent function for
// other tooling (debug/host code), so this keeps that surface available to
// compiled-path consumers too.
export function compareValues(expected: Array<number | boolean>, actual: Value, type: ValueType, epsilon = 1e-4): boolean {
  if (type === "ref" || actual.type === "ref") {
    const data = actual.data as string[];
    return expected.every((item, index) => String(item) === String(data[index] ?? data[0] ?? ""));
  }
  if (type === "bool") {
    const data = actual.data as boolean[];
    return expected.every((item, index) => Boolean(item) === Boolean(data[index] ?? data[0]));
  }
  const data = actual.data as number[];
  return expected.every((item, index) => {
    const expectedValue = item;
    const actualValue = data[index] ?? data[0];
    if (typeof expectedValue === "number" && Number.isNaN(expectedValue)) {
      return Number.isNaN(actualValue);
    }
    if (expectedValue === Infinity || expectedValue === -Infinity) {
      return actualValue === expectedValue;
    }
    return Math.abs(Number(expectedValue) - actualValue) <= epsilon;
  });
}

export function judgeTest(makeEngine: () => EngineLike, testJson: TestJson): TestResult {
  const failures: string[] = [];
  for (const test of testJson.tests) {
    const engine = makeEngine();
    // Per the corpus protocol, the whole graph runs on load: every
    // event/onStart node activates (the oracle's entryPoints list is only
    // a subset useful for driving sub-tests individually — evaluateGraphTests
    // ignores it too).
    engine.start();

    // Duration = max over every sent event's expectedDuration payload
    // field, UNION every declared event's default expectedDuration —
    // mirrors interpreter.ts's evaluateGraphTests exactly (it folds in
    // *all* graph.events defaults unconditionally, not only ones actually
    // sent; see engine.ts's EngineLike.eventDefaults doc comment for why).
    let duration = 0;
    for (const sent of engine.sentEvents) {
      const d = sent.payload[3];
      if (Number.isFinite(d)) {
        duration = Math.max(duration, d);
      }
    }
    for (const d of engine.eventDefaults) {
      if (d !== undefined && Number.isFinite(d)) {
        duration = Math.max(duration, d);
      }
    }

    const deadline = duration + 0.25;
    const step = 1 / 60;
    while (engine.time < deadline) {
      engine.advance(step);
    }

    for (const subTest of test.subTests) {
      const passedVar = engine.getVariableByIndex(subTest.successResultVarId);
      const passed = passedVar ? Boolean((passedVar.data as unknown[])[0]) : false;
      if (!passed) {
        const value = engine.getVariableByIndex(subTest.resultVarId);
        failures.push(
          `${test.name} :: ${subTest.name} expected ${JSON.stringify(subTest.expectedResultValue)} got ${JSON.stringify(value?.data ?? null)}`
        );
      }
    }
  }
  return { ok: failures.length === 0, failures };
}
