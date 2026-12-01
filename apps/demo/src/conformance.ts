// `?conformance=1` mode: NO renderer, NO rAF — a bare THREE.Scene path
// exposing `window.__conformance` for a (future, M3) node-side runner to
// drive over CDP/puppeteer. Per the plan: "judgeTest ... is SYNCHRONOUS ->
// must run inside the page ... renderer-less (bare THREE.Scene, no GL) —
// sidesteps the sandbox's headless-GPU limits." Nothing here ever
// constructs a WebGPURenderer/WebGLRenderer or calls requestAnimationFrame.
//
// M2 scope (this file): the full runTest() implementation (decode GLB ->
// GLTFLoader.parse -> real ThreeInteractivityHost -> real adapter pointer
// writes -> judgeTest in-page -> diagnostics), EXCEPT the judge import
// itself is a locally-vendored copy (tests/conformance/protocol.ts — see
// that file's provenance header) rather than a package import, since
// `@gltfi/conformance` isn't published (F8). M3 adds the node-side runner +
// subset orchestration on top of this.
//
// Also exposes smokeTrafficLight(): a fully renderer-less, GPU-free
// self-check (load TrafficLight.glb -> find its event/onSelect target node
// -> host.select() it -> tick 2s -> assert a material color actually
// changed) used by scripts/demo-smoke.mjs so CI can prove the demo's
// GLB->host->pointer-write pipeline works without ever touching a GPU.
//
// M4 additions: runInteractionTest() (UserInteractions/eventOnSelect,
// eventOnHover — see judgeInteractionTest's own header for why these need a
// local fork of judgeTest rather than judgeTest itself) and perfFlocking()
// (the Flocking showcase Model's avg host.tick() cost over a 10-simulated-
// second window, driven by scripts/perf-flocking.mjs — see that script and
// INTEGRATION-NOTES.md's Flocking perf note).
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Value } from "@gltfi/runtime";
import {
  buildGlbV2,
  parseGlb,
  registerInteractivity,
  ThreeInteractivityHost,
  engineLikeFromHost,
  type IndexTables,
  type UnknownPointerEntry
} from "@gltfi/three-adapter";
import { judgeTest, type EngineLike as ProtocolEngineLike, type TestJson, type TestResult } from "../../../tests/conformance/protocol.js";
import { MODELS } from "./models.js";

export type ConformanceRunResult = {
  ok: boolean;
  failures: string[];
  unhandledPointers: UnknownPointerEntry[];
};

export type SmokeResult = {
  ok: boolean;
  message: string;
  consoleErrors: string[];
};

export type PerfResult = {
  ok: boolean;
  message: string;
  ticks: number;
  avgTickMs: number;
  minTickMs: number;
  maxTickMs: number;
  totalWallMs: number;
};

type ParsedGltf = {
  scene: THREE.Object3D;
  parser: { json: any; associations: Map<unknown, { nodes?: number; meshes?: number; materials?: number; textures?: number }> };
};

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function parseGltf(loader: GLTFLoader, buffer: ArrayBuffer): Promise<ParsedGltf> {
  return new Promise((resolvePromise, rejectPromise) => {
    loader.parse(buffer, "", resolvePromise as (gltf: unknown) => void, rejectPromise);
  });
}

// Bridges the adapter's own (deliberately loose, `unknown`-returning)
// EngineLike (packages/adapter/src/testing.ts's engineLikeFromHost) onto
// tests/conformance/protocol.ts's stricter, kernel-`Value`-returning
// EngineLike. The runtime shape is identical — InteractivityRuntime's own
// getVariable() already returns a real @gltfi/runtime Value, testing.ts just
// widens the TS return type to `unknown` to avoid depending on @gltfi/runtime
// from packages/adapter at all — so this is a type-only reconciliation
// cast, not a behavior difference.
function toProtocolEngine(engine: ReturnType<typeof engineLikeFromHost>): ProtocolEngineLike {
  return {
    start: () => engine.start(),
    advance: (dt: number) => engine.advance(dt),
    getVariableByIndex: (index: number) => engine.getVariableByIndex(index) as Value,
    get variableCount() {
      return engine.variableCount;
    },
    get time() {
      return engine.time;
    },
    get sentEvents() {
      return engine.sentEvents;
    },
    get eventDefaults() {
      return engine.eventDefaults;
    }
  };
}

// Shared by runTest/runInteractionTest/perfFlocking: fresh GLTFLoader (no
// shared cache across calls) -> registerInteractivity -> parse -> real
// ThreeInteractivityHost over the real parsed scene/tables.
// The glTF 2.1 pointer conformance assets (gltf21/absent_array_length) list
// scene root nodes that do not exist (`scenes[0].nodes: [0..4]` with a single
// node). The interpreter never touches the scene graph, but three's
// GLTFLoader dereferences them. Drop dangling scene-root indices so the stock
// loader can build a scene; the interpreter still receives the repaired JSON,
// whose graph/pointer semantics are unchanged. A no-op for every other asset.
function dropDanglingSceneRoots(glbBuffer: ArrayBuffer): ArrayBuffer {
  const { json, bin } = parseGlb(glbBuffer);
  const count = Array.isArray(json.nodes) ? json.nodes.length : 0;
  let changed = false;
  for (const scene of Array.isArray(json.scenes) ? json.scenes : []) {
    if (Array.isArray(scene.nodes) && scene.nodes.some((n: number) => n >= count)) {
      scene.nodes = scene.nodes.filter((n: number) => n < count);
      changed = true;
    }
  }
  return changed ? buildGlbV2(json, bin ?? undefined) : glbBuffer;
}

async function buildHostFromGlbBuffer(glbBuffer: ArrayBuffer): Promise<{ host: ThreeInteractivityHost; gltf: ParsedGltf }> {
  const loader = new GLTFLoader();
  // The glTF 2.1 conformance assets carry bare `files`/`externalAssets`
  // entries (pointer tests only) that the structural 2.1 validator rejects.
  registerInteractivity(loader, { validateGltf21: false, externalAssets: false });
  const repaired = dropDanglingSceneRoots(glbBuffer);
  const gltf = await parseGltf(loader, repaired);
  const host = new ThreeInteractivityHost({
    gltf: gltf.parser.json,
    parser: gltf.parser,
    scene: gltf.scene,
    glbBuffer: repaired
  });
  return { host, gltf };
}

// Decodes+parses `glbB64` once, builds ONE fresh ThreeInteractivityHost, and
// judges `testJsonString` against it. `judgeTest`'s `makeEngine` callback is
// invoked once per `testJson.tests[]` entry — every test-Json file in the
// corpus (external/glTF-Test-Assets-Interactivity/Tests/Interactivity/**/
// test-Json/*.json, verified against the whole corpus at build time) has
// exactly one `tests[]` entry, so wrapping the SAME host on every
// makeEngine() call is equivalent here to run-interp.ts's "truly fresh
// engine per call" pattern; a hypothetical multi-entry test file would need
// this rewritten to build a fresh host per call (GLTFLoader.parse is async,
// judgeTest's makeEngine is not, so that would require parsing every entry
// up front — straightforward if this assumption ever breaks).
export async function runTest(glbB64: string, testJsonString: string): Promise<ConformanceRunResult> {
  const glbBuffer = base64ToArrayBuffer(glbB64);
  const testJson = JSON.parse(testJsonString) as TestJson;

  const { host, gltf } = await buildHostFromGlbBuffer(glbBuffer);

  const makeEngine = () => toProtocolEngine(engineLikeFromHost(host, gltf.parser.json));
  const result: TestResult = judgeTest(makeEngine, testJson);

  return {
    ok: result.ok,
    failures: result.failures,
    unhandledPointers: [...host.diagnostics().unknownPointers]
  };
}

// M4 stretch: UserInteractions/eventOnSelect + UserInteractions/eventOnHover
// — the KHR_node_selectability/hoverability event tests, structurally
// excluded from test-index.json/mathtests-index.json because they need a
// synthesized user gesture (see tests/conformance/EXCLUSIONS.md's
// "UserInteractions/" section and the corpus's own
// Tests/Interactivity/UserInteractions/README.md, "How to run these
// automatically" — this function follows that README's suggested flow
// almost verbatim).
//
// `judgeTest` (protocol.ts) cannot drive these: its EngineLike protocol has
// no "select"/"hover" hook at all, and even if it did, judgeTest's own
// per-test loop has no concept of "do X at some point before the deadline."
// Rather than editing the vendored protocol.ts (breaking its verbatim-
// upstream provenance guarantee — see that file's own header), this is a
// deliberate LOCAL FORK of judgeTest's body with one insertion point added:
// right after `engine.start()`, before the duration/advance loop, every
// `requiredInteractions` entry with `expectation: "mustFire"` gets
// synthesized via the REAL host (not the EngineLike wrapper — `select`/
// `hover` aren't part of that protocol at all) — a `select` for
// event/onSelect targets, a hover-in-then-out pair for event/onHoverIn +
// event/onHoverOut targets (both events need to fire within the graph's own
// ~20s internal window, so hovering "in" and immediately back "out" gives
// both the earliest possible chance to fire — see this repo's own graph
// dump notes for why: the corpus's flow/setDelay(20) branch is what
// actually checks whether the interaction happened, so any earlier moment
// works). `mustNotFire` targets get no action at all, per the corpus
// README's own instruction ("just don't touch them").
//
// `select` passes a REAL (finite) rayOrigin, not the default NaN triple
// `ThreeInteractivityHost.select` otherwise falls back to — the
// eventOnSelect oracle has its own subtest asserting
// `event/onSelect`'s `selectionRayOrigin` output socket came out fully
// finite (`math/isNaN` on each component, OR'd, expected `false` — i.e. "no
// component is NaN"), modeling a real pointer/controller gesture that DOES
// have a 3D ray behind it. Found by tracing that subtest's graph nodes by
// hand (packages/runtime/src/interpreter.ts's own event/onSelect socket
// handling confirms `selectionRayOrigin` is a verbatim echo of whatever
// `SceneAdapter`'s selection call provided) after this function's first
// version passed no rayOrigin at all and failed that one subtest.
export type RequiredInteraction = {
  type: "select" | "hover";
  expectation: "mustFire" | "mustNotFire";
  targetNodeId: number;
};

type UserInteractionTestJson = TestJson & {
  tests: Array<TestJson["tests"][number] & { requiredInteractions?: RequiredInteraction[] }>;
};

function judgeInteractionTest(host: ThreeInteractivityHost, engine: ProtocolEngineLike, testJson: UserInteractionTestJson): TestResult {
  const failures: string[] = [];
  for (const test of testJson.tests) {
    engine.start();

    for (const interaction of test.requiredInteractions ?? []) {
      if (interaction.expectation !== "mustFire") {
        continue;
      }
      if (interaction.type === "select") {
        // The corpus (f99d9b6) checks the selection point lies on the target
        // cube, so synthesize a hit at the node's world-space bounding-box centre.
        const obj = host.getTables().nodeByIndex[interaction.targetNodeId];
        const c = new THREE.Box3().setFromObject(obj).getCenter(new THREE.Vector3());
        host.select(interaction.targetNodeId, [c.x, c.y, c.z], [c.x, c.y, c.z + 5]);
      } else {
        host.hover(interaction.targetNodeId, [0, 0, 0]); // event/onHoverIn
        host.hover(-1); // immediately move off again -> event/onHoverOut
      }
    }

    // Duration/advance/subTest logic below is an intentional line-for-line
    // copy of protocol.ts's judgeTest body (see that file for the
    // authoritative version) — kept in sync by hand since this is a fork,
    // not a wrapper; the only functional difference from judgeTest is the
    // interaction-synthesis block above.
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

export async function runInteractionTest(glbB64: string, testJsonString: string): Promise<ConformanceRunResult> {
  const glbBuffer = base64ToArrayBuffer(glbB64);
  const testJson = JSON.parse(testJsonString) as UserInteractionTestJson;

  const { host, gltf } = await buildHostFromGlbBuffer(glbBuffer);
  const engine = toProtocolEngine(engineLikeFromHost(host, gltf.parser.json));
  const result = judgeInteractionTest(host, engine, testJson);

  return {
    ok: result.ok,
    failures: result.failures,
    unhandledPointers: [...host.diagnostics().unknownPointers]
  };
}

// Scans the resolved KHR_interactivity graph JSON for every event/onSelect
// node's configured target node index — same field
// packages/runtime/src/host.ts's InteractivityRuntime.setSelection consults
// internally (triggerNodeEvent reads node.configuration.nodeIndex.value[0]).
// Ported from the sibling monorepo's scripts/smoke-host.mjs (same logic,
// same field path), which this file's smokeTrafficLight() otherwise mirrors
// end to end but with a real ThreeInteractivityHost/ThreeSceneAdapter in the
// loop instead of a recording stub.
function findOnSelectTargets(gltfJson: any): number[] {
  const interactivity = gltfJson?.extensions?.KHR_interactivity;
  const graphJson = interactivity?.graphs?.[interactivity?.graph ?? 0];
  const targets = new Set<number>();
  for (const node of graphJson?.nodes ?? []) {
    const declaration = graphJson.declarations[node.declaration];
    if (declaration?.op === "event/onSelect") {
      const nodeIndex = node.configuration?.nodeIndex?.value?.[0];
      if (typeof nodeIndex === "number") {
        targets.add(nodeIndex);
      }
    }
  }
  return [...targets];
}

// Every color-bearing Material slot across every tracked glTF material index
// (tables.materialsByIndex — a clone-array per material index, see
// packages/adapter/src/tables.ts), as hex strings, for before/after
// comparison. Materials without a `.color` (rare among the pbrMetallicRoughness
// materials GLTFLoader produces, but not guaranteed) are skipped rather than
// counted as "unchanged", so they can't produce a false negative.
function snapshotMaterialColors(tables: IndexTables): string[] {
  const colors: string[] = [];
  for (const materials of tables.materialsByIndex) {
    for (const material of materials ?? []) {
      const colored = material as THREE.Material & { color?: THREE.Color };
      if (colored.color) {
        colors.push(`${colored.color.getHexString()}:${colored.opacity}`);
      }
    }
  }
  return colors;
}

export async function smokeTrafficLight(): Promise<SmokeResult> {
  const consoleErrors: string[] = [];
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    consoleErrors.push(args.map((a) => String(a)).join(" "));
    originalConsoleError.apply(console, args as []);
  };

  try {
    const response = await fetch("/models/TrafficLight.glb");
    if (!response.ok) {
      return { ok: false, message: `fetch /models/TrafficLight.glb failed: ${response.status}`, consoleErrors };
    }
    const glbBuffer = await response.arrayBuffer();

    const loader = new GLTFLoader();
    registerInteractivity(loader);
    const gltf = await parseGltf(loader, glbBuffer);
    const gltfJson = gltf.parser.json;

    const selectTargets = findOnSelectTargets(gltfJson);
    if (selectTargets.length === 0) {
      return { ok: false, message: "TrafficLight.glb has no event/onSelect handlers to drive", consoleErrors };
    }

    const host = new ThreeInteractivityHost({
      gltf: gltfJson,
      parser: gltf.parser,
      scene: gltf.scene,
      glbBuffer
    });
    const tables = host.getTables();
    const before = snapshotMaterialColors(tables);

    host.start();
    for (const nodeIndex of selectTargets) {
      host.select(nodeIndex, [0, 0, 0]);
    }

    const STEP = 1 / 60;
    for (let elapsed = 0; elapsed < 2; elapsed += STEP) {
      host.tick(STEP);
    }

    const after = snapshotMaterialColors(tables);
    const changed = before.length > 0 && before.length === after.length && before.some((hex, i) => hex !== after[i]);

    return {
      ok: changed && consoleErrors.length === 0,
      message: changed
        ? "a tracked material's color/opacity changed after select() + 2s of tick()"
        : `no tracked material color changed after select() + 2s of tick() (before=${before.length}, after=${after.length})`,
      consoleErrors
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? (error.stack ?? error.message) : String(error), consoleErrors };
  } finally {
    console.error = originalConsoleError;
  }
}

// M4: Flocking perf note (INTEGRATION-NOTES.md + README) — measures
// host.tick()'s real (wall-clock) cost over a 600-tick / 10-simulated-second
// window at a fixed 1/60s step, IN THE HEADLESS PAGE (no renderer, no rAF —
// same renderer-less discipline as the rest of this file), driven by
// scripts/perf-flocking.mjs. Flocking is the corpus's densest showcase
// Model (1709 KHR_interactivity graph nodes per the plan/INTEGRATION-NOTES —
// by far the most pointer-write volume per tick of the 13 showcase Models),
// making it this repo's own stress test for the pointer-router's per-frame
// write cost. The timed span (`host.tick(dt)` + `host.consumeDirty()`)
// matches apps/demo/src/gallery.ts's own rAF-loop measurement exactly, so
// this number is directly comparable to the gallery overlay's live
// "tick() avg" readout — just headless and over a fixed, reproducible
// window instead of whatever the render loop's actual frame timing happens
// to be.
export async function perfFlocking(): Promise<PerfResult> {
  const response = await fetch("/models/Flocking.glb");
  if (!response.ok) {
    return { ok: false, message: `fetch /models/Flocking.glb failed: ${response.status}`, ticks: 0, avgTickMs: 0, minTickMs: 0, maxTickMs: 0, totalWallMs: 0 };
  }
  const glbBuffer = await response.arrayBuffer();
  const { host } = await buildHostFromGlbBuffer(glbBuffer);

  host.start();

  const STEP = 1 / 60;
  const SIMULATED_SECONDS = 10;
  const totalTicks = Math.round(SIMULATED_SECONDS / STEP); // 600

  // A few warm-up ticks first (JIT/inline-cache warmup, first-write clone
  // allocations in tables.ts's getOrCloneTextureForWrite, etc.) so the
  // measured window reflects steady-state cost, not one-time setup —
  // excluded from the average, matching how a real render loop's first
  // couple of frames are never representative either.
  for (let i = 0; i < 10; i += 1) {
    host.tick(STEP);
    host.consumeDirty();
  }

  let totalWallMs = 0;
  let minTickMs = Infinity;
  let maxTickMs = 0;
  for (let i = 0; i < totalTicks; i += 1) {
    const t0 = performance.now();
    host.tick(STEP);
    host.consumeDirty();
    const elapsed = performance.now() - t0;
    totalWallMs += elapsed;
    minTickMs = Math.min(minTickMs, elapsed);
    maxTickMs = Math.max(maxTickMs, elapsed);
  }

  const avgTickMs = totalWallMs / totalTicks;
  return {
    ok: true,
    message: `${totalTicks} ticks (${SIMULATED_SECONDS}s simulated @ 1/60s step) over Flocking.glb`,
    ticks: totalTicks,
    avgTickMs,
    minTickMs,
    maxTickMs,
    totalWallMs
  };
}

export type ModelSweepEntry = {
  id: string;
  ok: boolean;
  message: string;
  unhandledPointers: UnknownPointerEntry[];
};

// M4 item 1's "all-13-Models sweep": renderer-less counterpart to A6's
// M2-era ad hoc puppeteer gallery-mode sweep (see INTEGRATION-NOTES.md's A6
// finding, which flagged its own one-off nature as "worth turning into an
// actual CI-checked assertion in M4" — this is that). Loads every showcase
// Model from `./models.js`'s canonical MODELS list (same id/file mapping
// the gallery dropdown uses, so this can't silently drift from what a user
// actually sees), starts each one's host, ticks 3 simulated seconds (long
// enough for every showcase graph's own onStart-triggered pointer bursts to
// have run at least once; several Models — Calculator, TrafficLight —
// otherwise only write pointers in response to a click this sweep never
// synthesizes, so their own onStart-only diagnostics are what's captured
// here, not their full interactive surface), and collects
// `host.diagnostics().unknownPointers` per model — driven by
// scripts/pointer-sweep.mjs, recorded in INTEGRATION-NOTES.md/README.md.
export async function sweepUnhandledPointers(): Promise<ModelSweepEntry[]> {
  const results: ModelSweepEntry[] = [];
  for (const model of MODELS) {
    try {
      const response = await fetch(model.file);
      if (!response.ok) {
        results.push({ id: model.id, ok: false, message: `fetch ${model.file} failed: ${response.status}`, unhandledPointers: [] });
        continue;
      }
      const glbBuffer = await response.arrayBuffer();
      if (model.group === "gltf21") {
        // glTF 2.1 fixtures have no graph: just prove the 2.1 front door
        // (GLBv3, quantization, WebP, external assets, ...) loads them.
        const loader = new GLTFLoader();
        registerInteractivity(loader);
        const g = await loader.parseAsync(glbBuffer, new URL(".", new URL(model.file, location.href)).href);
        let objects = 0;
        g.scene.traverse(() => (objects += 1));
        results.push({ id: model.id, ok: objects > 1, message: `glTF 2.1 fixture loaded (${objects} objects)`, unhandledPointers: [] });
        continue;
      }
      const { host } = await buildHostFromGlbBuffer(glbBuffer);
      host.start();
      const STEP = 1 / 60;
      for (let elapsed = 0; elapsed < 3; elapsed += STEP) {
        host.tick(STEP);
      }
      results.push({ id: model.id, ok: true, message: "loaded + ticked 3s", unhandledPointers: [...host.diagnostics().unknownPointers] });
    } catch (error) {
      results.push({
        id: model.id,
        ok: false,
        message: error instanceof Error ? (error.stack ?? error.message) : String(error),
        unhandledPointers: []
      });
    }
  }
  return results;
}

export function initConformanceMode(root: HTMLElement): void {
  root.innerHTML = `
    <div class="conformance-shell">
      <div>?conformance=1 mode active.<br />window.__conformance.{runTest, runInteractionTest, smokeTrafficLight, perfFlocking, sweepUnhandledPointers} are ready.</div>
    </div>
  `;

  (
    window as unknown as {
      __conformance: {
        runTest: typeof runTest;
        runInteractionTest: typeof runInteractionTest;
        smokeTrafficLight: typeof smokeTrafficLight;
        perfFlocking: typeof perfFlocking;
        sweepUnhandledPointers: typeof sweepUnhandledPointers;
      };
    }
  ).__conformance = {
    runTest,
    runInteractionTest,
    smokeTrafficLight,
    perfFlocking,
    sweepUnhandledPointers
  };
}
