#!/usr/bin/env node
// Regenerates vendor/gltfi-{kernel,runtime}-0.0.1.tgz from the sibling
// gltf-interactivity monorepo (assumed checked out at ../gltf-interactivity,
// same convention as gltf-interactivity-vscode/scripts). Vendoring instead of
// `npm install`ing published packages because the @gltfi/* packages are not
// published to npm yet (blocked on `npm login` — see INTEGRATION-NOTES.md F7).
//
// @gltfi/gltf used to be vendored here too, purely because @gltfi/runtime's
// package.json declared a dependency on it that its own source never
// actually imported (INTEGRATION-NOTES.md F1). F1 was fixed upstream
// (gltf-interactivity@7280003 dropped the dead dependency from
// packages/runtime/package.json) and nothing in THIS repo ever imported
// @gltfi/gltf directly, so it was dropped from here too — see the F1
// checklist entry in INTEGRATION-NOTES.md.
//
// Usage: node scripts/refresh-vendor.mjs
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const monorepoRoot = resolve(repoRoot, "..", "gltf-interactivity");
const vendorDir = join(repoRoot, "vendor");

const PACKAGES = [
  { dir: "kernel", tarballPrefix: "gltfi-kernel-" },
  { dir: "runtime", tarballPrefix: "gltfi-runtime-" }
];

function run(command, args, cwd) {
  console.log(`$ (${cwd}) ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) {
    console.error(`refresh-vendor: "${command} ${args.join(" ")}" failed in ${cwd}`);
    process.exit(result.status ?? 1);
  }
}

if (!existsSync(monorepoRoot)) {
  console.error(`refresh-vendor: expected sibling monorepo at ${monorepoRoot} — not found.`);
  process.exit(1);
}

console.log(`refresh-vendor: building ${monorepoRoot} ...`);
run("pnpm", ["build"], monorepoRoot);

mkdirSync(vendorDir, { recursive: true });

for (const pkg of PACKAGES) {
  const pkgDir = join(monorepoRoot, "packages", pkg.dir);
  if (!existsSync(pkgDir)) {
    console.error(`refresh-vendor: missing monorepo package directory ${pkgDir}`);
    process.exit(1);
  }

  // Clear any stale tarballs from a previous run so we don't accidentally
  // pick one up below.
  for (const entry of readdirSync(pkgDir)) {
    if (entry.startsWith(pkg.tarballPrefix) && entry.endsWith(".tgz")) {
      unlinkSync(join(pkgDir, entry));
    }
  }

  run("pnpm", ["pack"], pkgDir);

  const produced = readdirSync(pkgDir).find((entry) => entry.startsWith(pkg.tarballPrefix) && entry.endsWith(".tgz"));
  if (!produced) {
    console.error(`refresh-vendor: "pnpm pack" in ${pkgDir} did not produce a ${pkg.tarballPrefix}*.tgz`);
    process.exit(1);
  }

  const dest = join(vendorDir, produced);
  copyFileSync(join(pkgDir, produced), dest);
  unlinkSync(join(pkgDir, produced));
  console.log(`refresh-vendor: wrote vendor/${produced}`);
}

console.log("refresh-vendor: done. Run `pnpm install` to pick up any version changes.");
