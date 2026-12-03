// Buffer sourcing for animation/accessor data (animation/start, KHR_animation_pointer
// sampling). The interpreter needs the bytes of every glTF buffer, not just the
// GLB BIN chunk: a .gltf asset can carry `data:` URIs or external .bin files.
//
//   - loader-based apps: registerInteractivity's plugin preloads every buffer
//     through the real GLTFParser (getDependency("buffer", i): GLB body, data
//     URIs and external URIs resolved with the loader's path/manager) and
//     stashes them per parser (see setPreloadedBuffers/getPreloadedBuffers);
//     ThreeInteractivityHost's (synchronous) constructor picks them up.
//   - loader-free apps: `await loadGltfBuffers(gltf, { glbBuffer?, loadExternal? })`
//     and pass the result as ThreeInteractivityHostOptions.buffers.
import { resolveGltfBuffers } from "@gltfi/runtime";
import { parseGlb } from "./glb.js";

export type LoadGltfBuffersOptions = {
  // The raw GLB container, if the asset came as a .glb (its BIN chunk feeds
  // the buffer without a uri).
  glbBuffer?: ArrayBuffer | Uint8Array;
  // Fetches an external (non-data:) buffer uri. Without it, external buffers
  // resolve to null.
  loadExternal?: (uri: string) => Promise<ArrayBuffer | Uint8Array | null | undefined> | ArrayBuffer | Uint8Array | null | undefined;
};

export function loadGltfBuffers(gltf: any, options: LoadGltfBuffersOptions = {}): Promise<Array<Uint8Array | null>> {
  const glbBin = options.glbBuffer ? parseGlb(options.glbBuffer).bin : null;
  const loadExternal = options.loadExternal;
  return resolveGltfBuffers(gltf, {
    glbBin,
    loadExternal: loadExternal ? (uri: string) => loadExternal(uri) : undefined
  });
}

const PRELOADED = new WeakMap<object, Array<Uint8Array | null>>();

export function setPreloadedBuffers(parser: object, buffers: Array<Uint8Array | null>): void {
  PRELOADED.set(parser, buffers);
}

export function getPreloadedBuffers(parser: object | undefined): Array<Uint8Array | null> | undefined {
  return parser ? PRELOADED.get(parser) : undefined;
}

// Best effort: every buffer via the parser, a failing one becomes null.
export async function preloadParserBuffers(parser: any): Promise<Array<Uint8Array | null> | undefined> {
  const count = parser?.json?.buffers?.length ?? 0;
  const load = typeof parser?.getDependency === "function"
    ? (i: number) => parser.getDependency("buffer", i)
    : typeof parser?.loadBuffer === "function"
      ? (i: number) => parser.loadBuffer(i)
      : undefined;
  if (!count || !load) {
    return undefined;
  }
  const out: Array<Uint8Array | null> = [];
  for (let i = 0; i < count; i++) {
    try {
      const b = await load(i);
      out.push(b instanceof Uint8Array ? b : b instanceof ArrayBuffer ? new Uint8Array(b) : null);
    } catch {
      out.push(null);
    }
  }
  return out;
}
