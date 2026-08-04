// PROVENANCE: ported from the sibling monorepo `gltf-interactivity`'s
// packages/conformance/src/assets.ts (as of this repo's M3 milestone — see
// ~/.claude/plans/shimmering-tinkering-puzzle.md's "Conformance gate"
// section). Behavior is unchanged (index loading + variant resolution
// including the flat-path fallback); only `DEFAULT_ROOT`'s relative path is
// adjusted for this repo's layout — the monorepo file lives at
// packages/conformance/src/assets.ts (3 levels above its repo root's
// external/), this file lives at tests/conformance/assets.ts (2 levels
// above this repo root's own external/ checkout, fetched by
// scripts/fetch-assets.mjs against the same corpus).
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_ROOT = path.resolve(
  import.meta.dirname,
  "../../external/glTF-Test-Assets-Interactivity/Tests/Interactivity"
);

export type TestAsset = { name: string; glbPath: string; testPath: string };

function readJson(filePath: string) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function loadIndex(root: string, fileName: string) {
  return readJson(path.join(root, fileName)) as Array<{
    name: string;
    variants: { "glTF-Binary": string; "test-Json": string };
  }>;
}

function resolveVariantPath(
  root: string,
  entry: { name: string; variants: { "glTF-Binary": string; "test-Json": string } }
): { glbPath: string; testPath: string } {
  const baseDir = path.join(root, entry.name);
  const glbPath = path.join(baseDir, "glTF-Binary", entry.variants["glTF-Binary"]);
  const testPath = path.join(baseDir, "test-Json", entry.variants["test-Json"]);
  if (fs.existsSync(glbPath) && fs.existsSync(testPath)) {
    return { glbPath, testPath };
  }

  const altGlb = path.join(root, entry.variants["glTF-Binary"]);
  const altTest = path.join(root, entry.variants["test-Json"]);
  if (fs.existsSync(altGlb) && fs.existsSync(altTest)) {
    return { glbPath: altGlb, testPath: altTest };
  }

  throw new Error(`Missing files for ${entry.name}`);
}

// `filterPrefix` matches the acceptance corpus's dotted test names
// (e.g. "math/", "type/", "ref/") — a plain `startsWith` against
// `entry.name`, same convention the monorepo's run-compiled.ts `--filter` uses.
export function loadTestAssets(root: string = DEFAULT_ROOT, filterPrefix?: string): TestAsset[] {
  const entries = [...loadIndex(root, "test-index.json"), ...loadIndex(root, "mathtests-index.json")];
  const filtered = filterPrefix ? entries.filter((e) => e.name.startsWith(filterPrefix)) : entries;
  return filtered.map((entry) => {
    const { glbPath, testPath } = resolveVariantPath(root, entry);
    return { name: entry.name, glbPath, testPath };
  });
}

// Added for this repo's M3 runner (not present upstream): looks an asset up
// by exact `name` rather than prefix, for subset.json-driven selection.
export function loadTestAssetsByName(names: readonly string[], root: string = DEFAULT_ROOT): TestAsset[] {
  const all = loadTestAssets(root);
  const byName = new Map(all.map((a) => [a.name, a]));
  const missing: string[] = [];
  const resolved: TestAsset[] = [];
  for (const name of names) {
    const asset = byName.get(name);
    if (!asset) {
      missing.push(name);
    } else {
      resolved.push(asset);
    }
  }
  if (missing.length > 0) {
    throw new Error(`subset.json references unknown test name(s): ${missing.join(", ")}`);
  }
  return resolved;
}
