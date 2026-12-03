// GLTFLoader plugin registration. Duck-typed against GLTFLoader's `.register()`
// method rather than importing three's GLTFLoader type: the only surface we
// touch is `.register(callback)`, and three@0.185.0 ships no .d.ts at all for
// examples/jsm (JSDoc-only — see INTEGRATION-NOTES.md's additional findings),
// so pinning to a duck type keeps this file working regardless of which
// three.js types package (or none) a consuming app has installed.
import { InteractivityValidationError, validateExtension } from "@gltfi/runtime";
import { buildIndexTables, IndexTables, type GLTFParserLike } from "./tables.js";
import { Gltf21Error, prepareGltf21, registerGltf21Info, type Gltf21Info, type PreparedGltf21 } from "./gltf21.js";
import { contextFor, loadExternalAssets, type ExternalAssetOptions } from "./external-assets.js";
import { addVisibleAnimationTracks } from "./visible-animation.js";
import { preloadParserBuffers, setPreloadedBuffers } from "./buffers.js";

export type GLTFLoaderLike = {
  register(callback: (parser: any) => any): unknown;
  // Present on a real GLTFLoader; used to install the glTF 2.1 front door.
  parse?: (...args: any[]) => unknown;
  parseAsync?(data: any, path: string): Promise<any>;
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
  // When true, validate the KHR_interactivity extension (if present) at load
  // time and throw InteractivityValidationError (with `err.diagnostics`) so
  // the GLTFLoader load rejects. Default false: validation then happens when
  // a ThreeInteractivityHost is constructed (which validates unless told not to).
  validate?: boolean;
  // glTF 2.1 front door: patch loader.parse so GLBv3 / 2.1 JSON is prepared
  // (prepareGltf21) before three sees it. Default true; a plain glTF 2.0
  // asset is passed through untouched.
  gltf21?: boolean;
  // Run validateGltf21 on 2.1 input and reject on errors (default true).
  // Warnings never reject. Set false for lenient loading.
  validateGltf21?: boolean;
  // glTF 2.1 external assets: `false` disables, an object configures
  // (fetchBytes, inlineBuffers, rootUri, maxDepth). Default enabled.
  externalAssets?: boolean | ExternalAssetOptions;
};

const STATE = Symbol.for("@gltfi/three-adapter.loader-state");
type LoaderState = { current?: PreparedGltf21; patched?: boolean; validate?: boolean };

// Wraps loader.parse (GLTFLoader.load/parseAsync both funnel through it) so
// the input is run through prepareGltf21 first; the prepared record is parked
// in `state.current` for the duration of the synchronous parse() call, which
// is exactly when GLTFLoader instantiates its plugins.
function patchLoaderParse(loader: GLTFLoaderLike): LoaderState {
  const holder = loader as unknown as Record<symbol, LoaderState>;
  const state = (holder[STATE] ??= {});
  if (state.patched || typeof loader.parse !== "function") {
    return state;
  }
  state.patched = true;
  const original = loader.parse.bind(loader);
  loader.parse = (data: any, path: string, onLoad: (g: unknown) => void, onError?: (e: unknown) => void) => {
    let prepared: PreparedGltf21;
    try {
      prepared = prepareGltf21(data, { baseUrl: path ?? "", validate: state.validate });
    } catch (error) {
      if (onError) {
        onError(error);
        return undefined;
      }
      throw error;
    }
    state.current = prepared;
    try {
      return original(prepared.data, prepared.path, onLoad, onError);
    } finally {
      state.current = undefined;
    }
  };
  return state;
}

// registerInteractivity(loader) — one real plugin (name "KHR_interactivity",
// afterRoot builds IndexTables from parser.associations + parser.json) plus
// the three named stub plugins above.
export function registerInteractivity(loader: GLTFLoaderLike, options: InteractivityPluginOptions = {}): void {
  const state = options.gltf21 === false ? ({} as LoaderState) : patchLoaderParse(loader);
  if (options.validateGltf21 !== undefined) {
    state.validate = options.validateGltf21;
  }
  const externalOptions: ExternalAssetOptions | undefined =
    options.externalAssets === false ? undefined : typeof options.externalAssets === "object" ? options.externalAssets : {};

  loader.register((parser: GLTFParserLike & { extensions?: any }) => {
    // Captured synchronously: GLTFLoader.parse instantiates plugins before
    // returning, while state.current is set.
    const prepared = state.current;
    return {
      name: "KHR_interactivity",
      afterRoot(result: { scene: any; animations?: any[]; parser?: any; userData: Record<string, unknown> }) {
        const downleveled = (parser as any).json;
        const semantic = prepared && !prepared.passthrough ? prepared.json : downleveled;
        const ext = semantic?.extensions?.KHR_interactivity;
        if (options.validate && ext) {
          const v = validateExtension(ext);
          if (!v.ok) {
            throw new InteractivityValidationError(v.diagnostics, "extension");
          }
        }
        const info: Gltf21Info = {
          json: semantic,
          downleveledJson: downleveled,
          featuresActive: prepared?.featuresActive ?? false,
          items: prepared?.items ?? [],
          warnings: prepared?.warnings ?? [],
          prepared,
          externalAssets: [],
          externalErrors: []
        };
        registerGltf21Info(info, parser, downleveled, result, result.parser);
        result.userData.gltf21 = info;

        const tables = buildIndexTables(parser, result.scene, semantic);
        result.userData.gltfInteractivityTables = tables;
        info.tables = tables;
        options.onTables?.(tables);

        // Sync part done (validation errors above throw synchronously, as
        // before); the rest is asynchronous.
        return (async () => {
          await addVisibleAnimationTracks(parser as any, result.animations, semantic, tables);
          // Animation/accessor data for every buffer source (GLB body, data:
          // URIs, external .bin): the sync host constructor can't fetch.
          // A prepared glTF 2.1 asset carries its own merged bin instead.
          const needsBuffers = Boolean(semantic?.extensions?.KHR_interactivity) || (semantic?.animations?.length ?? 0) > 0 || (result.animations?.length ?? 0) > 0;
          if (needsBuffers && !prepared?.bin) {
            const loaded = await preloadParserBuffers(parser);
            if (loaded) {
              setPreloadedBuffers(parser, loaded);
            }
          }
          if (externalOptions && externalOptions.enabled !== false && prepared && !prepared.passthrough && loader.parseAsync) {
            const ctx = contextFor(prepared);
            const rootKey = ctx.stack.length === 0 ? (externalOptions.rootUri ?? "<root>") : ctx.stack[ctx.stack.length - 1];
            const loaded = await loadExternalAssets({
              loader: loader as { parseAsync(data: any, path: string): Promise<any> },
              semanticJson: semantic,
              tables,
              prepared,
              baseUrl: prepared.baseUrl,
              options: externalOptions,
              stack: ctx.stack.slice(0, Math.max(0, ctx.stack.length - 1)),
              depth: ctx.depth,
              selfKey: rootKey
            });
            info.externalAssets = loaded.instances;
            info.externalErrors = loaded.errors;
          }
        })();
      }
    };
  });

  for (const name of STUB_EXTENSION_NAMES) {
    loader.register(() => ({ name }));
  }
}

export { Gltf21Error };
