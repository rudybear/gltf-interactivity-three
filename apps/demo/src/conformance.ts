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
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { Value } from "@gltfi/kernel";
import {
  registerInteractivity,
  ThreeInteractivityHost,
  engineLikeFromHost,
  type IndexTables,
  type UnknownPointerEntry
} from "@gltfi/three-adapter";
import { judgeTest, type EngineLike as ProtocolEngineLike, type TestJson, type TestResult } from "../../../tests/conformance/protocol.js";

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
// getVariable() already returns a real @gltfi/kernel Value, testing.ts just
// widens the TS return type to `unknown` to avoid depending on @gltfi/kernel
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

  const loader = new GLTFLoader(); // fresh loader per test call — no shared cache across tests
  registerInteractivity(loader);
  const gltf = await parseGltf(loader, glbBuffer);

  const host = new ThreeInteractivityHost({
    gltf: gltf.parser.json,
    parser: gltf.parser,
    scene: gltf.scene,
    glbBuffer
  });

  const makeEngine = () => toProtocolEngine(engineLikeFromHost(host, gltf.parser.json));
  const result: TestResult = judgeTest(makeEngine, testJson);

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

export function initConformanceMode(root: HTMLElement): void {
  root.innerHTML = `
    <div class="conformance-shell">
      <div>?conformance=1 mode active.<br />window.__conformance.runTest(glbBase64, testJsonString) / .smokeTrafficLight() are ready.</div>
    </div>
  `;

  (window as unknown as { __conformance: { runTest: typeof runTest; smokeTrafficLight: typeof smokeTrafficLight } }).__conformance = {
    runTest,
    smokeTrafficLight
  };
}
