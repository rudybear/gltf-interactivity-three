// glTF 2.1 external assets (`files[]`, `externalAssets[]`, `node.externalAsset`).
//
// Spec (2.1 draft, "File References" / "Referencing External Assets"): a node
// with `externalAsset` gets the root nodes of the referenced asset's default
// scene attached as its children; every referencing node behaves as if it
// instantiated DISTINCT copies of the nested asset's objects; cycles are
// forbidden; `aliases` on a gltf file redirect resources the nested asset
// references by exact URI; embedded (data URL / bufferView) nested assets
// resolve their relative URIs against the PARENT's base.
//
// Implementation decisions (the spec is silent; see INTEGRATION-NOTES.md):
//   * One GLTFLoader parse PER INSTANCE (no shared geometry/materials across
//     instances), so each instance has its own IndexTables and pointer space.
//   * The nested scene's roots are re-parented under the referencing node's
//     Object3D (no clone needed: the instance's own parse produced them).
//   * A nested asset that carries KHR_interactivity runs as its own
//     engine instance per instantiated copy (host.ts), all joined to one
//     shared runtime EventBus: public custom events cross assets; pointers
//     stay local to each asset's own JSON/tables.
import * as THREE from "three";
import {
  Gltf21Error,
  bytesToUri,
  getGltf21Info,
  parseGltfInput,
  prepareGltf21FromContainer,
  type Gltf21Info,
  type PreparedGltf21
} from "./gltf21.js";
import type { IndexTables } from "./tables.js";

export type ExternalAssetOptions = {
  // Disable external-asset instantiation entirely (default enabled).
  enabled?: boolean;
  // Byte fetcher for non-data URLs. Default: global fetch.
  fetchBytes?: (url: string) => Promise<ArrayBuffer | Uint8Array>;
  // Inline nested buffers (fetched via fetchBytes) as data/blob URIs instead
  // of letting GLTFLoader fetch them. Aliased buffers are always inlined.
  inlineBuffers?: boolean;
  // Seed for root-cycle detection (the root asset's own absolute URL).
  rootUri?: string;
  // Maximum nesting depth (default 16); exceeding it reports a cycle.
  maxDepth?: number;
  // What to do when one nested asset cannot be fetched/parsed: "warn"
  // (default) skips that instance, records the error in
  // Gltf21Info.externalErrors and console.warns; "throw" rejects the whole
  // load. A cycle (spec: MUST NOT) always rejects.
  onError?: "warn" | "throw";
};

export type ExternalAssetInstance = {
  // Node (in the REFERENCING asset) carrying `externalAsset`.
  nodeIndex: number;
  externalAssetIndex: number;
  fileIndex: number;
  // Identity used for cycle detection (resolved URL or embedded-file key).
  key: string;
  // The referencing node's Object3D (parent of `roots`).
  object: THREE.Object3D;
  // Nested default-scene roots now attached under `object`.
  roots: THREE.Object3D[];
  // The nested GLTFLoader result (scene/animations/parser/userData).
  gltf: any;
  info: Gltf21Info | undefined;
  tables: IndexTables | undefined;
  // Instances nested one level deeper (== info.externalAssets).
  children: ExternalAssetInstance[];
};

type LoaderLike = { parseAsync(data: any, path: string): Promise<any> };

type Context = { stack: string[]; depth: number };
// prepared asset -> nesting context (set before the nested parse; read by that
// parse's plugin instance).
const contextByPrepared = new WeakMap<object, Context>();
export function contextFor(prepared: PreparedGltf21 | undefined): Context {
  return (prepared && contextByPrepared.get(prepared)) || { stack: [], depth: 0 };
}

function isSchemeUri(uri: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(uri) || uri.startsWith("//");
}

export function resolveUri(uri: string, base: string): string {
  if (isSchemeUri(uri) || !base) {
    return uri;
  }
  try {
    return new URL(uri, base).href;
  } catch {
    // base itself relative
  }
  const loc = (globalThis as { location?: { href?: string } }).location?.href;
  if (loc) {
    try {
      return new URL(uri, new URL(base, loc)).href;
    } catch {
      // fall through
    }
  }
  return (base.endsWith("/") ? base : base.replace(/[^/]*$/, "")) + uri;
}

function dirOf(url: string): string {
  const cut = url.split(/[?#]/)[0];
  return cut.slice(0, cut.lastIndexOf("/") + 1);
}

function decodeDataUrl(uri: string): Uint8Array {
  const comma = uri.indexOf(",");
  const header = uri.slice(5, comma);
  const payload = uri.slice(comma + 1);
  if (/;base64$/i.test(header)) {
    const bin = atob(payload);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new TextEncoder().encode(decodeURIComponent(payload));
}

async function defaultFetchBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Gltf21Error(`external asset: failed to fetch ${url} (${res.status})`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

type AssetSource = {
  json: any; // semantic JSON of the REFERENCING asset
  baseUrl: string;
  // BIN bytes of the referencing asset's GLB (buffer 0 without a uri).
  bin?: Uint8Array;
  key: string;
};

class FileResolver {
  private readonly bufferCache = new Map<number, Promise<Uint8Array>>();
  private readonly fileCache = new Map<number, Promise<Uint8Array>>();
  constructor(
    private readonly src: AssetSource,
    private readonly fetchBytes: (url: string) => Promise<ArrayBuffer | Uint8Array>
  ) {}

  async uriBytes(uri: string): Promise<Uint8Array> {
    if (/^data:/i.test(uri)) return decodeDataUrl(uri);
    const raw = await this.fetchBytes(resolveUri(uri, this.src.baseUrl));
    return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  }

  private bufferBytes(index: number): Promise<Uint8Array> {
    let p = this.bufferCache.get(index);
    if (!p) {
      const def = this.src.json?.buffers?.[index];
      if (!def) {
        p = Promise.reject(new Gltf21Error(`external asset: buffer ${index} does not exist`));
      } else if (typeof def.uri === "string") {
        p = this.uriBytes(def.uri);
      } else if (index === 0 && this.src.bin) {
        p = Promise.resolve(this.src.bin);
      } else {
        p = Promise.reject(new Gltf21Error(`external asset: buffer ${index} has no data source`));
      }
      this.bufferCache.set(index, p);
    }
    return p;
  }

  fileBytes(fileIndex: number): Promise<Uint8Array> {
    let p = this.fileCache.get(fileIndex);
    if (!p) {
      const def = this.src.json?.files?.[fileIndex];
      if (!def) {
        p = Promise.reject(new Gltf21Error(`external asset: files[${fileIndex}] does not exist`));
      } else if (typeof def.uri === "string") {
        p = this.uriBytes(def.uri);
      } else if (typeof def.bufferView === "number") {
        const bv = this.src.json?.bufferViews?.[def.bufferView];
        if (!bv) {
          p = Promise.reject(new Gltf21Error(`external asset: bufferViews[${def.bufferView}] does not exist`));
        } else {
          p = this.bufferBytes(bv.buffer).then((all) => {
            const start = bv.byteOffset ?? 0;
            return all.slice(start, start + bv.byteLength);
          });
        }
      } else {
        p = Promise.reject(new Gltf21Error(`external asset: files[${fileIndex}] has neither uri nor bufferView`));
      }
      this.fileCache.set(fileIndex, p);
    }
    return p;
  }

  // Cycle-detection identity of files[fileIndex].
  fileKey(fileIndex: number): string {
    const def = this.src.json?.files?.[fileIndex];
    if (typeof def?.uri === "string") {
      return /^data:/i.test(def.uri) ? `${this.src.key}#file${fileIndex}` : resolveUri(def.uri, this.src.baseUrl);
    }
    return `${this.src.key}#file${fileIndex}`;
  }

  fileBase(fileIndex: number): string {
    const def = this.src.json?.files?.[fileIndex];
    // Embedded (data URL / bufferView) assets resolve relative URIs against
    // the parent's base (spec implementation note).
    if (typeof def?.uri === "string" && !/^data:/i.test(def.uri)) {
      return dirOf(resolveUri(def.uri, this.src.baseUrl));
    }
    return this.src.baseUrl;
  }
}

// Applies the file's `aliases` (parent-relative file indices) and resolves
// relative resource URIs of the nested JSON. Returns true when it changed
// the JSON.
async function rewriteNestedJson(
  json: any,
  fileDef: any,
  resolver: FileResolver,
  parentJson: any,
  nestedBase: string,
  inlineBuffers: boolean,
  resolverFor: (uri: string) => Promise<Uint8Array>
): Promise<boolean> {
  let changed = false;
  const aliases = new Map<string, number>();
  for (const a of Array.isArray(fileDef?.aliases) ? fileDef.aliases : []) {
    if (typeof a?.alias === "string" && typeof a?.file === "number") aliases.set(a.alias, a.file);
  }
  const mimeFor = (fileIndex: number) => parentJson?.files?.[fileIndex]?.mimeType ?? "application/octet-stream";
  const visit = async (items: any[] | undefined, kind: "buffers" | "images" | "files") => {
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item.uri !== "string" || /^data:/i.test(item.uri)) continue;
      const alias = aliases.get(item.uri);
      if (alias !== undefined) {
        item.uri = bytesToUri(await resolver.fileBytes(alias), mimeFor(alias));
        changed = true;
      } else if (kind === "buffers" && inlineBuffers) {
        item.uri = bytesToUri(await resolverFor(resolveUri(item.uri, nestedBase)));
        changed = true;
      } else if (kind === "images" && nestedBase && !isSchemeUri(item.uri)) {
        // GLTFLoader resolves against its `path` argument anyway; keep relative.
      }
    }
  };
  await visit(json.buffers, "buffers");
  await visit(json.images, "images");
  await visit(json.files, "files");
  return changed;
}

export type LoadExternalAssetsArgs = {
  loader: LoaderLike;
  semanticJson: any;
  tables: IndexTables;
  prepared?: PreparedGltf21;
  // BIN of the referencing GLB when `prepared` is unavailable.
  bin?: Uint8Array;
  baseUrl: string;
  options: ExternalAssetOptions;
  stack: string[];
  depth: number;
  selfKey: string;
};

export type LoadExternalAssetsResult = { instances: ExternalAssetInstance[]; errors: Array<{ nodeIndex: number; error: unknown }> };

export async function loadExternalAssets(args: LoadExternalAssetsArgs): Promise<LoadExternalAssetsResult> {
  const { semanticJson: json, tables, options } = args;
  const nodes: any[] = Array.isArray(json?.nodes) ? json.nodes : [];
  const errors: LoadExternalAssetsResult["errors"] = [];
  if (!nodes.some((n) => typeof n?.externalAsset === "number")) {
    return { instances: [], errors };
  }
  const maxDepth = options.maxDepth ?? 16;
  if (args.depth >= maxDepth) {
    throw new Gltf21Error(`external assets: nesting deeper than ${maxDepth} levels (probable cycle): ${args.stack.join(" -> ")}`, [], "cycle");
  }
  const fetchBytes = options.fetchBytes ?? defaultFetchBytes;
  const resolver = new FileResolver({ json, baseUrl: args.baseUrl, bin: args.prepared?.bin ?? args.bin, key: args.selfKey }, fetchBytes);
  const instances: ExternalAssetInstance[] = [];

  for (let nodeIndex = 0; nodeIndex < nodes.length; nodeIndex += 1) {
    const extIndex = nodes[nodeIndex]?.externalAsset;
    if (typeof extIndex !== "number") continue;
    try {
      const extDef = json.externalAssets?.[extIndex];
      const fileIndex = extDef?.file;
      const fileDef = typeof fileIndex === "number" ? json.files?.[fileIndex] : undefined;
      if (!extDef || !fileDef) {
        throw new Gltf21Error(`external assets: node ${nodeIndex} references missing externalAssets[${extIndex}] / file`);
      }
      const object = tables.nodeByIndex[nodeIndex];
      if (!object) continue;

      const key = resolver.fileKey(fileIndex);
      const stack = [...args.stack, args.selfKey];
      if (stack.includes(key)) {
        throw new Gltf21Error(`external assets: cycle detected: ${[...stack, key].join(" -> ")}`, [], "cycle");
      }

      const bytes = await resolver.fileBytes(fileIndex);
      // Not an object copy: parseGltfInput produces a fresh container per instance.
      const raw = bytes.slice().buffer as ArrayBuffer;
      const container = parseGltfInput(raw);
      const nestedBase = resolver.fileBase(fileIndex);
      const changed = await rewriteNestedJson(
        container.json,
        fileDef,
        resolver,
        json,
        nestedBase,
        options.inlineBuffers === true,
        (url) => fetchBytes(url).then((b) => (b instanceof Uint8Array ? b : new Uint8Array(b)))
      );
      const prepared = prepareGltf21FromContainer(container, raw, { baseUrl: nestedBase }, changed);
      contextByPrepared.set(prepared, { stack: [...stack, key], depth: args.depth + 1 });
      const gltf = await args.loader.parseAsync(prepared.data, prepared.path);

      const roots: THREE.Object3D[] = gltf.scene ? [...gltf.scene.children] : [];
      for (const root of roots) {
        object.add(root);
      }
      const info = getGltf21Info(gltf.parser) ?? getGltf21Info(gltf);
      instances.push({
        nodeIndex,
        externalAssetIndex: extIndex,
        fileIndex,
        key,
        object,
        roots,
        gltf,
        info,
        tables: gltf.userData?.gltfInteractivityTables,
        children: info?.externalAssets ?? []
      });
    } catch (error) {
      if (options.onError === "throw" || (error instanceof Gltf21Error && error.kind === "cycle")) {
        throw error;
      }
      errors.push({ nodeIndex, error });
      console.warn(`@gltfi/three-adapter: external asset of node ${nodeIndex} skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { instances, errors };
}
