// The 17 KHR_interactivity showcase Models (glTF-Test-Assets-Interactivity's
// Models/ directory — see the plan's "Verified integration surface" note:
// this repo's must-have pointer-router family set was derived to cover all
// 13 of these). Populated locally by `pnpm sync:models`
// (scripts/sync-demo-models.mjs), which copies each Model's glTF-Binary GLB
// from external/ into public/models/<id>.glb (renamed on copy — source
// basenames vary, e.g. Ghost's is "ghost_v2.glb", Puzzle's is
// "PlaceOnClickPuzzle.glb" — so this list's `file` URLs are predictable
// without depending on those upstream filenames).
export type ModelDef = {
  id: string;
  label: string;
  file: string;
  // "showcase" (default): the interactivity corpus models. "gltf21": the
  // engine-agnostic glTF 2.1 fixtures (public/gltf21, copied from
  // tests/fixtures/gltf-2.1), which exercise the adapter's 2.1 front door.
  group?: "showcase" | "gltf21";
};

export const MODELS: ModelDef[] = [
  { id: "ABeautifulGameInteractivity", label: "A Beautiful Game", file: "/models/ABeautifulGameInteractivity.glb" },
  { id: "ActiveCamera", label: "Active Camera", file: "/models/ActiveCamera.glb" },
  { id: "BowShooting", label: "Bow Shooting", file: "/models/BowShooting.glb" },
  { id: "Calculator", label: "Calculator", file: "/models/Calculator.glb" },
  { id: "ConstructionSite", label: "Construction Site", file: "/models/ConstructionSite.glb" },
  { id: "Events", label: "Events", file: "/models/Events.glb" },
  { id: "Flocking", label: "Flocking", file: "/models/Flocking.glb" },
  { id: "Ghost", label: "Ghost", file: "/models/Ghost.glb" },
  { id: "MagicBall", label: "Magic Ball", file: "/models/MagicBall.glb" },
  { id: "MiniChess", label: "Mini Chess", file: "/models/MiniChess.glb" },
  { id: "PerformanceTest", label: "Performance Test", file: "/models/PerformanceTest.glb" },
  { id: "PhysicsMath", label: "Physics Math", file: "/models/PhysicsMath.glb" },
  { id: "Puzzle", label: "Puzzle (Place On Click)", file: "/models/Puzzle.glb" },
  { id: "SnailRace", label: "Snail Race", file: "/models/SnailRace.glb" },
  { id: "Sundial", label: "Sundial", file: "/models/Sundial.glb" },
  { id: "TrafficLight", label: "Traffic Light", file: "/models/TrafficLight.glb" },
  { id: "WhackAMole", label: "Whack-A-Mole", file: "/models/WhackAMole.glb" },
  // Not part of the official showcase corpus above (so `pnpm sync:models`
  // never touches it) — the release build of the sibling gltf-interactivity-
  // game repo's racer, copied in manually from its dist/r4.glb. Same
  // gitignored public/models/ convention as every entry above; re-copy
  // after that repo's `pnpm release` produces a new dist/r4.glb.
  { id: "r4-racer", label: "R4 Racer (game)", file: "/models/R4Racer.glb" }
];

// glTF 2.1 (draft) fixtures. None carries a KHR_interactivity graph: they
// demonstrate loading (GLBv3, quantization, WebP), core `visible` /
// `emissiveStrength` (+ the animated `visible` channel), shapes/bounding
// volumes (toggle "Bounding volumes") and external assets (Appendix C).
export const GLTF21_MODELS: ModelDef[] = [
  { id: "g21-visible", label: "visible (+ animated Blinker)", file: "/gltf21/visible.gltf", group: "gltf21" },
  { id: "g21-emissive-strength", label: "emissiveStrength", file: "/gltf21/emissive-strength.gltf", group: "gltf21" },
  { id: "g21-glbv3-multichunk", label: "GLBv3 multi-chunk", file: "/gltf21/glbv3-multichunk.glb", group: "gltf21" },
  { id: "g21-external-assets-a", label: "External assets (Appendix C, asset A)", file: "/gltf21/external-assets/asset-a.gltf", group: "gltf21" },
  { id: "g21-shapes-bounding-volumes", label: "Shapes + bounding volumes", file: "/gltf21/shapes-bounding-volumes.gltf", group: "gltf21" },
  { id: "g21-quantized", label: "Quantized attributes", file: "/gltf21/quantized.gltf", group: "gltf21" },
  { id: "g21-webp", label: "WebP texture", file: "/gltf21/webp.gltf", group: "gltf21" }
];
MODELS.push(...GLTF21_MODELS);

export const DEFAULT_MODEL_ID = "TrafficLight";

export function findModel(id: string): ModelDef | undefined {
  return MODELS.find((model) => model.id === id);
}
