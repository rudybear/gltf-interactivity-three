// Animation/accessor data must work for every glTF buffer source, not only
// the GLB BIN chunk: `data:` URIs, external .bin files (via loadGltfBuffers /
// the `buffers` option / the GLTFLoader plugin's preload).
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { IndexTables, ThreeInteractivityHost, loadGltfBuffers, registerInteractivity } from "../src/index.js";

if (!(globalThis as any).ProgressEvent) {
  (globalThis as any).ProgressEvent = class ProgressEvent extends Event {
    constructor(type: string, init: any = {}) {
      super(type);
      Object.assign(this, init);
    }
  };
}

// times [0,1]; node translation (0,0,0)->(10,0,0); baseColorFactor red->blue;
// roughness 0 -> 1 (pointer channels).
const BIN = (() => {
  const f = new Float32Array([0, 1, 0, 0, 0, 10, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 1]);
  return new Uint8Array(f.buffer.slice(0));
})();
const b64 = (u8: Uint8Array) => Buffer.from(u8).toString("base64");

function gltfJson(uri: string, scene = true): any {
  const view = (byteOffset: number, byteLength: number) => ({ buffer: 0, byteOffset, byteLength });
  return {
    asset: { version: "2.0" },
    extensionsUsed: ["KHR_interactivity", "KHR_animation_pointer"],
    buffers: [{ uri, byteLength: BIN.byteLength }],
    bufferViews: [view(0, 8), view(8, 24), view(32, 32), view(64, 8)],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 2, type: "SCALAR", min: [0], max: [1] },
      { bufferView: 1, componentType: 5126, count: 2, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: 2, type: "VEC4" },
      { bufferView: 3, componentType: 5126, count: 2, type: "SCALAR" }
    ],
    ...(scene ? { scenes: [{ nodes: [0] }], scene: 0 } : {}),
    nodes: [{ name: "Mover" }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1], roughnessFactor: 0 } }],
    animations: [
      {
        samplers: [
          { input: 0, output: 1, interpolation: "LINEAR" },
          { input: 0, output: 2, interpolation: "LINEAR" },
          { input: 0, output: 3, interpolation: "LINEAR" }
        ],
        channels: [
          { sampler: 0, target: { node: 0, path: "translation" } },
          { sampler: 1, target: { path: "pointer", extensions: { KHR_animation_pointer: { pointer: "/materials/0/pbrMetallicRoughness/baseColorFactor" } } } },
          { sampler: 2, target: { path: "pointer", extensions: { KHR_animation_pointer: { pointer: "/materials/0/pbrMetallicRoughness/roughnessFactor" } } } }
        ]
      }
    ],
    extensions: {
      KHR_interactivity: {
        graphs: [
          {
            types: [{ signature: "int" }, { signature: "ref" }, { signature: "float" }],
            declarations: [{ op: "event/onStart" }, { op: "pointer/get" }, { op: "animation/start" }],
            nodes: [
              { declaration: 0, flows: { out: { node: 2, socket: "in" } } },
              {
                declaration: 1,
                configuration: { pointer: { value: ["/animations/[a]"] }, type: { value: [1] } },
                values: { a: { type: 0, value: [0] } }
              },
              {
                declaration: 2,
                values: {
                  animation: { node: 1, socket: "value" },
                  startTime: { type: 2, value: [0] },
                  endTime: { type: 2, value: [1] },
                  speed: { type: 2, value: [1] }
                }
              }
            ]
          }
        ]
      }
    }
  };
}

function sceneTables() {
  const mover = new THREE.Object3D();
  const material = new THREE.MeshStandardMaterial({ color: 0xff0000, roughness: 0 });
  const tables = new IndexTables();
  tables.setNode(0, mover);
  tables.setMaterials(0, [material]);
  return { tables, mover, material };
}

function run(host: ThreeInteractivityHost) {
  host.start();
  host.tick(0.001);
  host.tick(0.5);
}

describe("buffer sources", () => {
  it("data: URI buffer drives animation/start without any GLB", () => {
    const { tables, mover } = sceneTables();
    const host = new ThreeInteractivityHost({ gltf: gltfJson(`data:application/octet-stream;base64,${b64(BIN)}`), tables });
    run(host);
    expect(mover.position.x).toBeGreaterThan(3);
    expect(mover.position.x).toBeLessThan(7);
    host.dispose();
  });

  it("without any buffer bytes the animation does not move the node", () => {
    const { tables, mover } = sceneTables();
    const host = new ThreeInteractivityHost({ gltf: gltfJson("missing.bin"), tables });
    run(host);
    expect(mover.position.x).toBe(0);
  });

  it("external buffer through loadGltfBuffers({ loadExternal }) + buffers option", async () => {
    const gltf = gltfJson("data.bin");
    const asked: string[] = [];
    const buffers = await loadGltfBuffers(gltf, {
      loadExternal: async (uri) => {
        asked.push(uri);
        return BIN.buffer.slice(0) as ArrayBuffer;
      }
    });
    expect(asked).toEqual(["data.bin"]);
    expect(buffers[0]?.byteLength).toBe(BIN.byteLength);
    const { tables, mover } = sceneTables();
    const host = new ThreeInteractivityHost({ gltf, tables, buffers });
    run(host);
    expect(mover.position.x).toBeGreaterThan(3);
    expect(mover.position.x).toBeLessThan(7);
  });

  it("KHR_animation_pointer channels on a material factor (data: URI asset)", () => {
    const { tables, material } = sceneTables();
    const host = new ThreeInteractivityHost({ gltf: gltfJson(`data:application/octet-stream;base64,${b64(BIN)}`), tables });
    run(host);
    expect(material.roughness).toBeGreaterThan(0.3);
    expect(material.roughness).toBeLessThan(0.7);
    expect(material.color.r).toBeGreaterThan(0.3);
    expect(material.color.r).toBeLessThan(0.7);
    expect(material.color.b).toBeGreaterThan(0.3);
    // ...and reaches the last keyframe.
    host.tick(2);
    expect(material.roughness).toBeCloseTo(1, 3);
    expect(material.color.b).toBeCloseTo(1, 3);
  });

  it("real GLTFLoader.parseAsync: external .bin resolved by the loader and preloaded by the plugin", async () => {
    const manager = new THREE.LoadingManager();
    const requested: string[] = [];
    manager.setURLModifier((url) => {
      requested.push(url);
      return url.endsWith("data.bin") ? `data:application/octet-stream;base64,${b64(BIN)}` : url;
    });
    const loader = new GLTFLoader(manager);
    registerInteractivity(loader);
    const gltf = await loader.parseAsync(JSON.stringify(gltfJson("data.bin")), "http://example.test/models/");
    expect(requested.some((u) => u.endsWith("data.bin"))).toBe(true);
    const host = new ThreeInteractivityHost({ gltf: gltf.parser.json, parser: gltf.parser, scene: gltf.scene });
    run(host);
    const mover = gltf.scene.getObjectByName("Mover")!;
    expect(mover.position.x).toBeGreaterThan(3);
    expect(mover.position.x).toBeLessThan(7);
  });

  it("real GLTFLoader.parseAsync: data: URI buffer", async () => {
    const loader = new GLTFLoader();
    registerInteractivity(loader);
    const gltf = await loader.parseAsync(JSON.stringify(gltfJson(`data:application/octet-stream;base64,${b64(BIN)}`)), "");
    const host = new ThreeInteractivityHost({ gltf: gltf.parser.json, parser: gltf.parser, scene: gltf.scene });
    run(host);
    expect(gltf.scene.getObjectByName("Mover")!.position.x).toBeGreaterThan(3);
  });
});
