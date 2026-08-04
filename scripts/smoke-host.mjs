#!/usr/bin/env node
// Headless proof that the interpreter + host wiring works with ZERO
// three.js, ZERO GLTFLoader, and ZERO renderer anywhere in the loop: parses
// a real GLB's JSON+BIN chunks with this repo's own glb.ts walker (the same
// one packages/adapter/src/host.ts falls back to), drives
// @gltfi/runtime's resolveGraph + InteractivityRuntime directly, binds a
// RECORDING stub SceneAdapter (a plain object matching the SceneAdapter
// shape — no three.js Object3D/Material in sight), programmatically selects
// the TrafficLight showcase asset's clickable node(s), ticks 2 simulated
// seconds, and asserts at least one
// /materials/*/pbrMetallicRoughness/baseColorFactor pointer write was
// recorded. That's the whole point: it proves GLB parsing -> graph
// resolution -> interpreter -> SceneAdapter dispatch is wired correctly
// end to end, with the three.js-specific router logic (pointer-router.ts)
// entirely out of the picture — vitest's pointer-router.test.ts already
// covers that half loader-free too, so between the two, nothing in this
// repo's M1 core requires a GPU or even three.js itself to verify.
//
// Requires `pnpm build` (packages/adapter/dist/glb.js) and
// `pnpm fetch:assets` (external/glTF-Test-Assets-Interactivity) to have run
// first — see package.json's own script ordering.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { InteractivityRuntime, resolveGraph } from "@gltfi/runtime";
import { parseGlb } from "../packages/adapter/dist/glb.js";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(here);
const glbPath = join(
  repoRoot,
  "external",
  "glTF-Test-Assets-Interactivity",
  "Models",
  "TrafficLight",
  "glTF-Binary",
  "TrafficLight.glb"
);

let bytes;
try {
  bytes = readFileSync(glbPath);
} catch (error) {
  console.error(`smoke-host: FAILED — could not read ${glbPath}`);
  console.error("smoke-host: run `pnpm fetch:assets` first.");
  console.error(error);
  process.exit(1);
}

const { json: gltf, bin } = parseGlb(bytes);

const graph = resolveGraph(gltf);
const runtime = new InteractivityRuntime(graph, gltf, bin ?? undefined);

const recordedWrites = [];
runtime.bindAdapter({
  applyPointer(pointer, value) {
    recordedWrites.push({ pointer, value });
  },
  // F3 (see INTEGRATION-NOTES.md): the interpreter never actually calls
  // these three — included only because SceneAdapter's TypeScript type
  // requires them structurally, same as the real ThreeSceneAdapter.
  setNodeVisibility() {},
  setNodeSelectable() {},
  setNodeHoverable() {}
});

// Find every event/onSelect handler's configured target node index, straight
// from the raw graph JSON — same field packages/runtime/src/host.ts's own
// InteractivityRuntime.setSelection consults internally (triggerNodeEvent
// reads node.configuration.nodeIndex.value[0] off each event/onSelect node).
const interactivity = gltf.extensions?.KHR_interactivity;
const graphJson = interactivity?.graphs?.[interactivity?.graph ?? 0];
const selectTargets = new Set();
for (const node of graphJson?.nodes ?? []) {
  const declaration = graphJson.declarations[node.declaration];
  if (declaration?.op === "event/onSelect") {
    const nodeIndex = node.configuration?.nodeIndex?.value?.[0];
    if (typeof nodeIndex === "number") {
      selectTargets.add(nodeIndex);
    }
  }
}

if (selectTargets.size === 0) {
  console.error("smoke-host: FAILED — TrafficLight.glb has no event/onSelect handlers to drive");
  process.exit(1);
}

console.log(`smoke-host: TrafficLight.glb select target node index(es): ${[...selectTargets].join(", ")}`);

runtime.start();
for (const nodeIndex of selectTargets) {
  runtime.setSelection(nodeIndex, [0, 0, 0]);
}

const STEP = 1 / 60;
const DURATION_SECONDS = 2;
for (let elapsed = 0; elapsed < DURATION_SECONDS; elapsed += STEP) {
  runtime.tick(STEP);
}

const baseColorWrites = recordedWrites.filter((entry) =>
  /^\/materials\/\d+\/pbrMetallicRoughness\/baseColorFactor$/.test(entry.pointer)
);

console.log(`smoke-host: ${recordedWrites.length} total pointer write(s), ${baseColorWrites.length} baseColorFactor write(s)`);
for (const write of baseColorWrites.slice(0, 5)) {
  console.log(`  ${write.pointer} = ${JSON.stringify(write.value)}`);
}

if (baseColorWrites.length === 0) {
  console.error(
    "smoke-host: FAILED — expected at least one baseColorFactor pointer write after selecting the click target(s) and ticking 2s"
  );
  process.exit(1);
}

console.log("smoke-host: PASSED");
