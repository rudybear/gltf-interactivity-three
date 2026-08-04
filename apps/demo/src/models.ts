// The 13 KHR_interactivity showcase Models (glTF-Test-Assets-Interactivity's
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
};

export const MODELS: ModelDef[] = [
  { id: "BowShooting", label: "Bow Shooting", file: "/models/BowShooting.glb" },
  { id: "Calculator", label: "Calculator", file: "/models/Calculator.glb" },
  { id: "ConstructionSite", label: "Construction Site", file: "/models/ConstructionSite.glb" },
  { id: "Events", label: "Events", file: "/models/Events.glb" },
  { id: "Flocking", label: "Flocking", file: "/models/Flocking.glb" },
  { id: "Ghost", label: "Ghost", file: "/models/Ghost.glb" },
  { id: "MagicBall", label: "Magic Ball", file: "/models/MagicBall.glb" },
  { id: "PhysicsMath", label: "Physics Math", file: "/models/PhysicsMath.glb" },
  { id: "Puzzle", label: "Puzzle (Place On Click)", file: "/models/Puzzle.glb" },
  { id: "SnailRace", label: "Snail Race", file: "/models/SnailRace.glb" },
  { id: "Sundial", label: "Sundial", file: "/models/Sundial.glb" },
  { id: "TrafficLight", label: "Traffic Light", file: "/models/TrafficLight.glb" },
  { id: "WhackAMole", label: "Whack-A-Mole", file: "/models/WhackAMole.glb" }
];

export const DEFAULT_MODEL_ID = "TrafficLight";

export function findModel(id: string): ModelDef | undefined {
  return MODELS.find((model) => model.id === id);
}
