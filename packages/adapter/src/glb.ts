// Standalone GLB (binary glTF container) walker: zero dependency on three.js
// or any loader. Two call sites need this:
//   1. host.ts's own fallback path, for apps that hand the host a raw
//      ArrayBuffer instead of (or in addition to) a GLTFLoader `parser`
//      (three's GLTFLoader already exposes the BIN chunk via
//      `parser.extensions["KHR_binary_glTF"].body` when it parsed the GLB
//      itself — this file is only consulted when that's unavailable).
//   2. scripts/smoke-host.mjs, which deliberately never touches three or
//      GLTFLoader at all (proving the interpreter + host wiring works
//      headless, with no renderer/loader in the loop whatsoever).
//
// GLB layout (glTF 2.0 spec, chunk 0 header):
//   uint32 magic ("glTF" = 0x46546C67, little-endian on disk)
//   uint32 version
//   uint32 length (whole file, bytes)
//   then repeated chunks: uint32 chunkLength, uint32 chunkType, chunkLength bytes of data
// chunkType 0x4E4F534A = "JSON", 0x004E4942 = "BIN\0".
const GLB_MAGIC = 0x46546c67;
const CHUNK_TYPE_JSON = 0x4e4f534a;
const CHUNK_TYPE_BIN = 0x004e4942;

export type ParsedGlb = {
  json: any;
  bin: Uint8Array | null;
};

export function parseGlb(buffer: ArrayBuffer | Uint8Array): ParsedGlb {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (bytes.byteLength < 12) {
    throw new Error("parseGlb: buffer too small to contain a GLB header");
  }
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error(`parseGlb: bad magic 0x${magic.toString(16)} — not a GLB file`);
  }

  let offset = 12;
  let json: any = null;
  let bin: Uint8Array | null = null;

  while (offset + 8 <= bytes.byteLength) {
    const chunkLength = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkLength;
    if (chunkEnd > bytes.byteLength) {
      break;
    }
    if (chunkType === CHUNK_TYPE_JSON) {
      const text = new TextDecoder().decode(bytes.subarray(chunkStart, chunkEnd));
      json = JSON.parse(text);
    } else if (chunkType === CHUNK_TYPE_BIN) {
      bin = bytes.subarray(chunkStart, chunkEnd);
    }
    offset = chunkEnd;
  }

  if (!json) {
    throw new Error("parseGlb: no JSON chunk found in GLB");
  }
  return { json, bin };
}
