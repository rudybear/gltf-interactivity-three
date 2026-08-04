#!/usr/bin/env node
// Clones the Khronos KHR_interactivity conformance/showcase corpus into
// external/ if it isn't already present. Copied from the monorepo's
// scripts/fetch-assets.mjs (same corpus, same shallow-clone strategy) so
// this repo can fetch its own copy independently rather than depending on
// the sibling monorepo's checkout.
import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = dirname(__dirname);
const assetsPath = join(repoRoot, "external", "glTF-Test-Assets-Interactivity");

if (existsSync(assetsPath)) {
  console.log("assets already present");
  process.exit(0);
}

const result = spawnSync(
  "git",
  [
    "clone",
    "--depth",
    "1",
    "https://github.com/KhronosGroup/glTF-Test-Assets-Interactivity",
    assetsPath,
  ],
  {
    stdio: "inherit",
  }
);

if (result.status !== 0) {
  process.exit(1);
}
