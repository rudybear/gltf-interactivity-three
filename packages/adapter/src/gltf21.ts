// glTF 2.1 (draft) front door for three's GLTFLoader.
//
// three r180+ accepts `asset.version: "2.1"` JSON but (a) misreads GLBv3
// containers (u64 sizes, chunk encodings, multi-chunk buffers), (b) ignores
// the 2.1 core properties `node.visible` / `material.emissiveStrength`, (c)
// does not understand `image/webp` / quantized attributes without their 2.0
// extension names, and (d) knows nothing of `buffer.chunk`, `files`,
// `externalAssets`. prepareGltf21() rewrites a 2.1 asset into something the
// stock loader reads correctly, using @gltfi/runtime's browser-safe
// `@gltfi/runtime/gltf` subpath (downlevelTo20 + convertGlbV3ToV2), while
// preserving every array INDEX (nodes/materials/meshes/... keep their
// positions; the downlevel only rewrites properties), so the adapter's
// IndexTables and the interpreter's pointer strings stay valid.
//
// The ORIGINAL 2.1 semantics are kept in `PreparedGltf21.json` and
// registered against the loaded parser (see registerGltf21Info) so
// ThreeInteractivityHost hands the interpreter the 2.1 JSON, not the
// down-leveled one.
import {
  bufferChunkIndex,
  compareVersions,
  convertGlbV3ToV2,
  downlevelTo20,
  getBufferBytes,
  minVersionAtLeast,
  parseContainer,
  tryParseVersion,
  validateGltf21,
  type Container,
  type DownlevelItem,
  type Gltf21Diagnostic
} from "@gltfi/runtime/gltf";

export type { DownlevelItem, Gltf21Diagnostic };

export type PrepareGltf21Options = {
  // Base URL/path for resolving relative URIs (GLTFLoader.parse's 2nd arg).
  baseUrl?: string;
  // How to turn a GLB-stored buffer into a URI in the (rare) fallback path
  // (unknown-but-referenced encodings are an error; this is for GLBv3
  // containers that cannot be merged into a GLBv2 — result >= 4 GiB). Default:
  // a blob: URL when URL.createObjectURL exists, else a base64 data: URI.
  bufferUri?: (bufferIndex: number, bytes: Uint8Array) => string;
  // Run validateGltf21 and throw on errors (default true).
  validate?: boolean;
};

export type PreparedGltf21 = {
  // What to hand GLTFLoader.parse(data, path, ...): an ArrayBuffer (GLBv2
  // bytes) or a JSON object.
  data: ArrayBuffer | object | string;
  // Second argument for GLTFLoader.parse.
  path: string;
  // The 2.1 semantic JSON the interpreter/pointer router must see. Its
  // buffer layout is consistent with `data` (GLBv3 merged into buffer 0).
  json: any;
  // The glTF 2.0 + extensions JSON that three actually parses.
  downleveledJson: any;
  // True when asset.minVersion >= 2.1 (core 2.1 features active).
  featuresActive: boolean;
  items: DownlevelItem[];
  // Validator diagnostics with severity "warning".
  warnings: Gltf21Diagnostic[];
  // GLB chunk indices dropped because no buffer referenced them.
  droppedChunks: number[];
  glbVersion?: 2 | 3;
  // BIN bytes of `data` when it is a GLB (buffer 0), for bufferView reads.
  bin?: Uint8Array;
  // True when nothing needed rewriting and `data` is the input unchanged.
  passthrough: boolean;
  baseUrl: string;
};

export class Gltf21Error extends Error {
  readonly diagnostics: Gltf21Diagnostic[];
  readonly kind?: "cycle";
  constructor(message: string, diagnostics: Gltf21Diagnostic[] = [], kind?: "cycle") {
    super(message);
    this.name = "Gltf21Error";
    this.diagnostics = diagnostics;
    this.kind = kind;
  }
}

// Registry: the loader-visible (down-leveled) JSON / parser -> 2.1 info.
// WeakMaps so nothing leaks past the parser's lifetime.
export type Gltf21Info = {
  json: any;
  downleveledJson: any;
  featuresActive: boolean;
  items: DownlevelItem[];
  warnings: Gltf21Diagnostic[];
  prepared?: PreparedGltf21;
  // Filled by the external-assets plugin step (see external-assets.ts).
  externalAssets: import("./external-assets.js").ExternalAssetInstance[];
  // Nested assets that failed to load and were skipped (onError: "warn").
  externalErrors: Array<{ nodeIndex: number; error: unknown }>;
  // IndexTables the loader plugin built for this load.
  tables?: import("./tables.js").IndexTables;
};

const infoByKey = new WeakMap<object, Gltf21Info>();

export function registerGltf21Info(info: Gltf21Info, ...keys: Array<object | undefined>): void {
  for (const key of keys) {
    if (key && typeof key === "object") {
      infoByKey.set(key, info);
    }
  }
}

// Looks up the 2.1 info by a parser, a parser.json object, or a loaded GLTF
// result (`result.parser`).
export function getGltf21Info(key: unknown): Gltf21Info | undefined {
  if (!key || typeof key !== "object") {
    return undefined;
  }
  const direct = infoByKey.get(key as object);
  if (direct) {
    return direct;
  }
  const k = key as { parser?: object; json?: object; userData?: { gltf21?: Gltf21Info } };
  return (k.userData?.gltf21 as Gltf21Info | undefined) ?? (k.parser ? infoByKey.get(k.parser) : undefined) ?? (k.json ? infoByKey.get(k.json) : undefined);
}

// The JSON the interpreter should consume for `gltf` (a parser.json or a
// loaded result): the 2.1 semantic JSON when known, else the argument.
export function semanticJsonOf(gltfJsonOrParser: any): any {
  const info = getGltf21Info(gltfJsonOrParser);
  return info ? info.json : gltfJsonOrParser;
}

// Data handed to GLTFLoader.parse -> the PreparedGltf21 that produced it, so a
// second prepareGltf21 on already-prepared data (e.g. parseGltf21 -> a patched
// loader.parse) is idempotent and keeps the 2.1 semantic JSON.
const preparedByData = new WeakMap<object, PreparedGltf21>();

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

function toBytes(input: ArrayBuffer | Uint8Array): Uint8Array {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}

// Minimal GLBv2 writer (header + JSON chunk space-padded + optional BIN chunk
// zero-padded). Returns a standalone ArrayBuffer.
export function buildGlbV2(json: unknown, bin?: Uint8Array): ArrayBuffer {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPadded = Math.ceil(jsonBytes.length / 4) * 4;
  const binPadded = bin ? Math.ceil(bin.length / 4) * 4 : 0;
  const total = 12 + 8 + jsonPadded + (bin ? 8 + binPadded : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonPadded, true);
  view.setUint32(16, CHUNK_JSON, true);
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonPadded);
  if (bin) {
    const o = 20 + jsonPadded;
    view.setUint32(o, binPadded, true);
    view.setUint32(o + 4, CHUNK_BIN, true);
    out.set(bin, o + 8);
  }
  return out.buffer;
}

export function bytesToUri(bytes: Uint8Array, mimeType = "application/octet-stream"): string {
  const g = globalThis as { URL?: { createObjectURL?: (b: unknown) => string }; Blob?: new (p: unknown[], o?: object) => unknown };
  if (bytes.length >= 1 << 20 && g.URL?.createObjectURL && g.Blob) {
    return g.URL.createObjectURL(new g.Blob([bytes as unknown as BlobPart], { type: mimeType }));
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

function defaultBufferUri(_index: number, bytes: Uint8Array): string {
  return bytesToUri(bytes);
}

function isGltf21Version(json: any): boolean {
  const v = tryParseVersion(json?.asset?.version);
  return !!v && compareVersions(v, "2.1") >= 0;
}

// True when the raw input is a GLB container of version 3, or 2.1-flavoured
// JSON; used to skip all work for plain glTF 2.0 assets.
function needsWork(container: Container): boolean {
  if (container.kind === "glb" && container.glbVersion === 3) {
    return true;
  }
  const json = container.json;
  return isGltf21Version(json) || json?.asset?.minVersion !== undefined;
}

function formatDiagnostics(diags: Gltf21Diagnostic[]): string {
  return diags.map((d) => `${d.code} ${d.pointer}: ${d.message}`).join("; ");
}

export type GltfInput = ArrayBuffer | Uint8Array | string | object;

export function parseGltfInput(input: GltfInput): Container {
  let container: Container;
  try {
    if (typeof input === "string") {
      container = parseContainer(input);
    } else if (input instanceof ArrayBuffer || ArrayBuffer.isView(input)) {
      const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : toBytes(input as Uint8Array);
      const isGlb = bytes.byteLength >= 4 && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true) === GLB_MAGIC;
      container = isGlb ? parseContainer(bytes) : parseContainer(new TextDecoder().decode(bytes));
    } else {
      container = { kind: "gltf", jsonText: "", json: input };
    }
  } catch (e) {
    throw new Gltf21Error(e instanceof Error ? e.message : String(e));
  }
  return container;
}

export function prepareGltf21(input: GltfInput, options: PrepareGltf21Options = {}): PreparedGltf21 {
  if (input && typeof input === "object") {
    const known = preparedByData.get(input);
    if (known) {
      return known;
    }
  }
  return prepareGltf21FromContainer(parseGltfInput(input), input, options);
}

// `force`: do the rewrite even for a plain-2.0-looking container (used when
// the caller already mutated container.json, e.g. external-asset alias
// rewriting).
export function prepareGltf21FromContainer(
  container: Container,
  input: GltfInput,
  options: PrepareGltf21Options = {},
  force = false
): PreparedGltf21 {
  const baseUrl = options.baseUrl ?? "";

  const passthroughResult = (): PreparedGltf21 => ({
    data: input as any,
    path: baseUrl,
    json: container.json,
    downleveledJson: container.json,
    featuresActive: false,
    items: [],
    warnings: [],
    droppedChunks: [],
    glbVersion: container.kind === "glb" ? (container.glbVersion ?? 2) : undefined,
    passthrough: true,
    baseUrl
  });

  if (!force && !needsWork(container)) {
    return passthroughResult();
  }

  const diagnostics = validateGltf21(container.json, container);
  const errors = diagnostics.filter((d) => d.severity === "error");
  if (options.validate !== false && errors.length > 0) {
    throw new Gltf21Error(`glTF 2.1 validation failed: ${formatDiagnostics(errors)}`, diagnostics);
  }
  const warnings = diagnostics.filter((d) => d.severity === "warning");

  let semantic: any;
  let down: ReturnType<typeof downlevelTo20>;
  let data: ArrayBuffer | object;
  let bin: Uint8Array | undefined;
  let droppedChunks: number[] = [];

  try {
    if (container.kind === "glb" && container.glbVersion === 3) {
      let converted: ReturnType<typeof convertGlbV3ToV2> | undefined;
      try {
        converted = convertGlbV3ToV2(container);
      } catch (e) {
        // Merging failed for a reason other than a bad chunk (e.g. > 4 GiB):
        // fall through to the URI path. Unknown encodings must still error.
        if (e instanceof Error && /encoding/i.test(e.message)) {
          throw e;
        }
      }
      if (converted) {
        droppedChunks = converted.droppedChunks;
        semantic = converted.json;
        const c2 = parseContainer(converted.bytes);
        bin = c2.kind === "glb" && c2.binaryChunk ? new Uint8Array(c2.binaryChunk) : undefined;
        down = downlevelTo20(semantic);
        data = buildGlbV2(down.json, bin);
      } else {
        const toUri = options.bufferUri ?? defaultBufferUri;
        semantic = structuredClone(container.json);
        (Array.isArray(semantic.buffers) ? semantic.buffers : []).forEach((buffer: any, i: number) => {
          if (bufferChunkIndex(container.json, i) !== undefined) {
            const bytes = getBufferBytes(container, i)!;
            buffer.uri = toUri(i, bytes);
            delete buffer.chunk;
          }
        });
        down = downlevelTo20(semantic);
        data = down.json;
      }
    } else if (container.kind === "glb") {
      semantic = container.json;
      down = downlevelTo20(semantic);
      bin = container.binaryChunk ? new Uint8Array(container.binaryChunk) : undefined;
      data = buildGlbV2(down.json, bin);
    } else {
      semantic = container.json;
      down = downlevelTo20(semantic);
      data = down.json;
    }
  } catch (e) {
    if (e instanceof Gltf21Error) throw e;
    throw new Gltf21Error(e instanceof Error ? e.message : String(e), diagnostics);
  }

  const prepared: PreparedGltf21 = {
    data,
    path: baseUrl,
    json: semantic,
    downleveledJson: down.json,
    featuresActive: down.featuresActive || minVersionAtLeast(semantic, "2.1"),
    items: down.items,
    warnings,
    droppedChunks,
    glbVersion: container.kind === "glb" ? (container.glbVersion ?? 2) : undefined,
    bin,
    passthrough: false,
    baseUrl
  };
  preparedByData.set(data, prepared);
  return prepared;
}

// Convenience: prepare + GLTFLoader.parseAsync in one call. `loader` may be
// any object with parseAsync(data, path) or parse(data, path, ok, err).
export function parseGltf21(
  loader: { parse: (...args: any[]) => unknown; parseAsync?: (data: any, path: string) => Promise<any> },
  input: ArrayBuffer | Uint8Array | string | object,
  options: PrepareGltf21Options = {}
): Promise<any> {
  const prepared = prepareGltf21(input, options);
  if (loader.parseAsync) {
    return loader.parseAsync(prepared.data, prepared.path);
  }
  return new Promise((resolve, reject) => {
    loader.parse(prepared.data, prepared.path, resolve, reject);
  });
}
