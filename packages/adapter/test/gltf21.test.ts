import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { prepareGltf21, registerInteractivity, getGltf21Info, parseGltf21 } from "../src/index.js";

// three's FileLoader (fetch path) constructs ProgressEvent, absent in node.
if (!(globalThis as any).ProgressEvent) {
  (globalThis as any).ProgressEvent = class ProgressEvent extends Event {
    constructor(type: string, init: any = {}) {
      super(type);
      Object.assign(this, init);
    }
  };
}

(globalThis as any).self ??= globalThis;

const FIX = join(import.meta.dirname, "../../../tests/fixtures/gltf-2.1");
const manifest = JSON.parse(readFileSync(join(FIX, "manifest.json"), "utf8")) as {
  files: Array<{ file: string; valid: boolean; role?: string; expect: Record<string, any> }>;
};

function read(file: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIX, file)));
}
function inputFor(file: string): ArrayBuffer | string {
  const bytes = read(file);
  return file.endsWith(".glb") ? (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer) : new TextDecoder().decode(bytes);
}

async function load(file: string, extra: Record<string, unknown> = {}): Promise<any> {
  const loader = new GLTFLoader();
  registerInteractivity(loader, {
    externalAssets: {
      fetchBytes: async (url) => new Uint8Array(readFileSync(new URL(url))),
      inlineBuffers: true
    }
  });
  // No image decoding in node: hand back a blank texture for every texture.
  loader.manager.addHandler(/^data:image\//, { load: (_url: string, onLoad: (t: THREE.Texture) => void) => onLoad(new THREE.Texture()) } as any);
  const dir = join(FIX, file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
  return loader.parseAsync(inputFor(file), pathToFileURL(dir).href + "/");
}

describe("prepareGltf21 over the shared manifest", () => {
  for (const entry of manifest.files.filter((f) => f.role !== "support")) {
    if (entry.valid) {
      it(`${entry.file}: loads through GLTFLoader`, async () => {
        const gltf = await load(entry.file);
        expect(gltf.scene).toBeTruthy();
        const info = getGltf21Info(gltf.parser);
        expect(info).toBeTruthy();
        if (entry.expect.nodeVisibility) {
          const tables = gltf.userData.gltfInteractivityTables;
          // effective visibility = own flag AND all ancestors
          for (const [idx, want] of Object.entries(entry.expect.nodeVisibility)) {
            let o: THREE.Object3D | null = tables.nodeByIndex[Number(idx)];
            let eff = true;
            while (o) {
              eff = eff && o.visible;
              o = o.parent;
            }
            expect(eff, `${entry.file} node ${idx}`).toBe(want);
          }
        }
        if (entry.expect.meshes?.[0]?.vertexCount) {
          let count = -1;
          gltf.scene.traverse((o: any) => {
            if (o.isMesh && count < 0) count = o.geometry.attributes.position.count;
          });
          expect(count).toBe(entry.expect.meshes[0].vertexCount);
        }
        if (entry.expect.images) {
          const tables = gltf.userData.gltfInteractivityTables;
          expect((tables.materialsByIndex[0][0] as THREE.MeshStandardMaterial).map).toBeTruthy();
          expect(gltf.parser.json.extensionsRequired).toContain("EXT_texture_webp");
        }
        if (entry.expect.materials) {
          const tables = gltf.userData.gltfInteractivityTables;
          for (const [idx, m] of Object.entries<any>(entry.expect.materials)) {
            const mat = tables.materialsByIndex[Number(idx)]?.[0] as THREE.MeshStandardMaterial | undefined;
            if (!mat) continue;
            const eff = mat.emissive.toArray().map((v) => v * mat.emissiveIntensity);
            m.effectiveEmissive.forEach((v: number, i: number) => expect(eff[i]).toBeCloseTo(v, 4));
          }
        }
      });
    } else {
      it(`${entry.file}: rejected (${entry.expect.errorSubstring})`, async () => {
        await expect(load(entry.file)).rejects.toThrow(new RegExp(entry.expect.errorSubstring, "i"));
        expect(() => prepareGltf21(inputFor(entry.file))).toThrow(new RegExp(entry.expect.errorSubstring, "i"));
      });
    }
  }
});

describe("prepareGltf21 details", () => {
  it("passes a plain 2.0 asset through untouched", () => {
    const json = { asset: { version: "2.0" }, nodes: [] };
    const p = prepareGltf21(json);
    expect(p.passthrough).toBe(true);
    expect(p.data).toBe(json);
  });

  it("GLBv3 becomes GLBv2 bytes and the semantic JSON keeps 2.1 properties", () => {
    const p = prepareGltf21(inputFor("glbv3-multichunk.glb"));
    expect(p.glbVersion).toBe(3);
    expect(new DataView(p.data as ArrayBuffer).getUint32(4, true)).toBe(2);
    expect(p.downleveledJson.asset.version).toBe("2.0");
    expect(p.json.buffers.every((b: any) => b.chunk === undefined)).toBe(true);
  });

  it("visible.gltf: indices preserved, core visible kept on semantic JSON, ext on loader JSON", async () => {
    const gltf = await load("visible.gltf");
    const info = getGltf21Info(gltf.parser)!;
    expect(info.json.nodes[0].visible).toBe(false);
    expect(gltf.parser.json.nodes[0].visible).toBeUndefined();
    expect(gltf.parser.json.nodes[0].extensions.KHR_node_visibility.visible).toBe(false);
    expect(gltf.parser.json.nodes.length).toBe(info.json.nodes.length);
    const tables = gltf.userData.gltfInteractivityTables;
    expect(tables.nodeByIndex[3].name).toBe("Blinker");
  });

  it("visible animation plays through a stock AnimationMixer", async () => {
    const gltf = await load("visible.gltf");
    const tables = gltf.userData.gltfInteractivityTables;
    const clip = gltf.animations[0];
    expect(clip.tracks.length).toBe(1);
    const mixer = new THREE.AnimationMixer(gltf.scene);
    mixer.clipAction(clip).play();
    const blinker = tables.nodeByIndex[3];
    mixer.setTime(0.5);
    expect(blinker.visible).toBe(true);
    mixer.setTime(1.5);
    expect(blinker.visible).toBe(false);
    mixer.setTime(2);
    expect(blinker.visible).toBe(true);
  });

  it("parseGltf21 helper works on a bare loader", async () => {
    const loader = new GLTFLoader();
    const gltf = await parseGltf21(loader, inputFor("glbv3-basic.glb"));
    expect(gltf.scene).toBeTruthy();
  });
});
