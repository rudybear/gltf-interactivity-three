// GLTFLoader plugin registration. Duck-typed against GLTFLoader's `.register()`
// method rather than importing three's GLTFLoader type: the only surface we
// touch is `.register(callback)`, and three@0.185.0 ships no .d.ts at all for
// examples/jsm (JSDoc-only — see INTEGRATION-NOTES.md's additional findings),
// so pinning to a duck type keeps this file working regardless of which
// three.js types package (or none) a consuming app has installed.
import { buildIndexTables, IndexTables, type GLTFParserLike } from "./tables.js";

export type GLTFLoaderLike = {
  register(callback: (parser: any) => any): unknown;
};

// KHR_node_visibility/selectability/hoverability define no extra JSON beyond
// a plain boolean property nested under `extensions` — GLTFLoader already
// round-trips arbitrary unknown extension JSON onto each node's userData
// with no plugin required, so there is nothing for a "real" plugin to parse
// here. The only reason these three exist is so that
// `extensionsUsed`/`extensionsRequired` recognize them as handled (see
// GLTFLoader.js's parse(): an extensionsRequired entry with no matching
// `plugins[name]` produces a console.warn — this repo verified that against
// the pinned three@0.185.0 source; it is NOT the hard failure the plan's
// exploration notes describe, see INTEGRATION-NOTES.md's additional
// findings). Registering the names anyway keeps the loader's own
// bookkeeping honest and costs nothing.
const STUB_EXTENSION_NAMES = ["KHR_node_visibility", "KHR_node_selectability", "KHR_node_hoverability"] as const;

export type InteractivityPluginOptions = {
  // Called once per load, right after IndexTables is built (GLTFLoader's
  // afterRoot timing — the scene graph and all materials/textures exist by
  // then, so association lookups are complete).
  onTables?: (tables: IndexTables) => void;
};

// registerInteractivity(loader) — one real plugin (name "KHR_interactivity",
// afterRoot builds IndexTables from parser.associations + parser.json) plus
// the three named stub plugins above.
export function registerInteractivity(loader: GLTFLoaderLike, options: InteractivityPluginOptions = {}): void {
  loader.register((parser: GLTFParserLike) => ({
    name: "KHR_interactivity",
    afterRoot(result: { scene: any; userData: Record<string, unknown> }) {
      const tables = buildIndexTables(parser, result.scene);
      result.userData.gltfInteractivityTables = tables;
      options.onTables?.(tables);
    }
  }));

  for (const name of STUB_EXTENSION_NAMES) {
    loader.register(() => ({ name }));
  }
}
