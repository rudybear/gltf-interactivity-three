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
// Excludes UserInteractions/* on purpose (see loadUserInteractionAssets
// below) — those two tests are structurally absent from both
// test-index.json and mathtests-index.json (confirmed: neither file lists
// a "UserInteractions/..." entry at all — the corpus's own index omits the
// category, per its README, because "these tests differ from all other
// test cases" and need a synthesized gesture, not oracle replay), so
// resolving them here would always throw "unknown test name(s)".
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

// M4 stretch (see tests/conformance/EXCLUSIONS.md's "UserInteractions/"
// section and apps/demo/src/conformance.ts's judgeInteractionTest): the two
// UserInteractions/* tests (eventOnSelect, eventOnHover) have no entry in
// either index file, so they're resolved by their known, fixed on-disk
// layout instead of loadTestAssets' index-driven lookup — mirroring
// resolveVariantPath's own `<root>/<name>/{glTF-Binary,test-Json}/<file>`
// convention, since the entries DO follow that same directory shape, just
// without an index.json enumerating them.
const USER_INTERACTION_TEST_NAMES = ["UserInteractions/eventOnSelect", "UserInteractions/eventOnHover"] as const;

export function loadUserInteractionAssets(root: string = DEFAULT_ROOT): TestAsset[] {
  return USER_INTERACTION_TEST_NAMES.map((name) => {
    const fileBaseName = name.split("/")[1];
    const glbPath = path.join(root, name, "glTF-Binary", `${fileBaseName}.glb`);
    const testPath = path.join(root, name, "test-Json", `${fileBaseName}.json`);
    if (!fs.existsSync(glbPath) || !fs.existsSync(testPath)) {
      throw new Error(`Missing UserInteractions files for ${name} (looked for ${glbPath} / ${testPath})`);
    }
    return { name, glbPath, testPath };
  });
}

export function isUserInteractionTestName(name: string): boolean {
  return (USER_INTERACTION_TEST_NAMES as readonly string[]).includes(name);
}
