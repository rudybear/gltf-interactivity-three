#!/usr/bin/env node
// Copies each showcase Model's glTF-Binary GLB from the fetched corpus
// (external/glTF-Test-Assets-Interactivity/Models/<Name>/glTF-Binary/*.glb,
// see scripts/fetch-assets.mjs) into apps/demo/public/models/<Name>.glb, so
// the demo's gallery mode (apps/demo/src/models.ts) has stable, predictable
// URLs to fetch from a Vite dev/preview server — source basenames vary
// (Ghost's is "ghost_v2.glb", Puzzle's is "PlaceOnClickPuzzle.glb", ...), so
// this renames on copy rather than preserving them. Output directory is
// gitignored (apps/demo/.gitignore) — rerun after every fresh
// `pnpm fetch:assets`.
import { readdirSync, mkdirSync, copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = dirname(__dirname);
const modelsRoot = join(repoRoot, "external", "glTF-Test-Assets-Interactivity", "Models");
const outDir = join(repoRoot, "apps", "demo", "public", "models");

if (!existsSync(modelsRoot)) {
  console.error(`sync-demo-models: ${modelsRoot} not found.`);
  console.error("sync-demo-models: run `pnpm fetch:assets` first.");
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });

const modelDirs = readdirSync(modelsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

let copied = 0;
for (const name of modelDirs) {
  const binDir = join(modelsRoot, name, "glTF-Binary");
  if (!existsSync(binDir)) {
    continue;
  }
  const glbFiles = readdirSync(binDir)
    .filter((file) => file.toLowerCase().endsWith(".glb"))
    .sort();
  if (glbFiles.length === 0) {
    console.warn(`sync-demo-models: no .glb under ${binDir}, skipping ${name}`);
    continue;
  }
  // Exactly one .glb per showcase Model's glTF-Binary dir in this corpus
  // (verified against the fetched corpus) — take the first (sorted) one if
  // that assumption ever breaks.
  const src = join(binDir, glbFiles[0]);
  const dest = join(outDir, `${name}.glb`);
  copyFileSync(src, dest);
  copied += 1;
  console.log(`sync-demo-models: ${name} <- ${glbFiles[0]}`);
}

console.log(`sync-demo-models: copied ${copied} model(s) into ${outDir}`);
if (copied === 0) {
  process.exit(1);
}
