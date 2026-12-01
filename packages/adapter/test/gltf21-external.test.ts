import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { registerInteractivity, ThreeInteractivityHost, getGltf21Info, Gltf21Error } from "../src/index.js";

if (!(globalThis as any).ProgressEvent) {
  (globalThis as any).ProgressEvent = class ProgressEvent extends Event {
    constructor(type: string, init: any = {}) {
      super(type);
      Object.assign(this, init);
    }
  };
}

const FIX = join(import.meta.dirname, "../../../tests/fixtures/gltf-2.1/external-assets");
const fetchBytes = async (url: string) => new Uint8Array(readFileSync(new URL(url)));

function newLoader(files: Record<string, string | Uint8Array> = {}) {
  const loader = new GLTFLoader();
  registerInteractivity(loader, {
    externalAssets: {
      inlineBuffers: true,
      fetchBytes: async (url) => {
        const hit = Object.entries(files).find(([k]) => url.endsWith(k));
        if (hit) return typeof hit[1] === "string" ? new TextEncoder().encode(hit[1]) : hit[1];
        return fetchBytes(url);
      }
    }
  });
  return loader;
}

function loadFixture(file: string) {
  const bytes = new Uint8Array(readFileSync(join(FIX, file)));
  const input = file.endsWith(".glb") ? (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer) : new TextDecoder().decode(bytes);
  return newLoader().parseAsync(input, pathToFileURL(FIX).href + "/");
}

type Tree = { name: string; children?: Tree[] };
function tree(o: THREE.Object3D): Tree {
  const kids = o.children.filter((c) => !(c as any).isLight && !c.userData.gltfiDebugHelper).map(tree);
  return kids.length ? { name: o.name, children: kids } : { name: o.name };
}
function strip(t: any): Tree {
  // GLTFLoader sanitizes node names (spaces -> underscores).
  const name = THREE.PropertyBinding.sanitizeNodeName(t.name);
  return t.children ? { name, children: t.children.map(strip) } : { name };
}

const manifest = JSON.parse(readFileSync(join(FIX, "../manifest.json"), "utf8"));

describe("external assets: instantiated hierarchy (spec Appendix C)", () => {
  for (const file of ["external-assets/asset-a.gltf", "external-assets/asset-a-embedded.glb", "external-assets/asset-a-aliases.gltf"]) {
    it(`${file}`, async () => {
      const gltf = await loadFixture(file.replace("external-assets/", ""));
      const expected = manifest.files.find((f: any) => f.file === file).expect;
      expect(tree(gltf.scene.children[0])).toEqual(strip(expected.sceneGraph));
      const info = getGltf21Info(gltf.parser)!;
      if (expected.externalAssetInstances) expect(info.externalAssets.length).toBe(expected.externalAssetInstances);
    });
  }

  it("each referencing node gets distinct copies (own geometry/objects)", async () => {
    const gltf = await loadFixture("asset-a.gltf");
    const [a1, a2] = [gltf.scene.children[0].children[0], gltf.scene.children[0].children[1]];
    expect(a1.children[0]).not.toBe(a2.children[0]);
    expect(a1.children[0].uuid).not.toBe(a2.children[0].uuid);
  });

  it("aliases redirect nested resources (asset-d.bin -> override.bin)", async () => {
    const gltf = await loadFixture("asset-a-aliases.gltf");
    const mesh = gltf.scene.getObjectByName("Root_Node_D1") as THREE.Mesh;
    const pos = mesh.geometry.attributes.position;
    const override = new Float32Array(new Uint8Array(readFileSync(join(FIX, "override.bin"))).buffer.slice(0, 36));
    expect(Array.from(pos.array)).toEqual(Array.from(override));
  });

  it("a node with both mesh and externalAsset is rejected", async () => {
    await expect(loadFixture("external-asset-with-mesh.gltf")).rejects.toThrow(/externalAsset and mesh/);
  });
});

function gltfJson(over: any): string {
  return JSON.stringify({ asset: { version: "2.1", minVersion: "2.1" }, scene: 0, scenes: [{ nodes: [0] }], ...over });
}
const dataUri = (mime: string, text: string) => `data:${mime};base64,${Buffer.from(text).toString("base64")}`;

describe("external assets: cycle detection", () => {
  it("A -> B -> A is reported", async () => {
    const a = gltfJson({ files: [{ uri: "b.gltf", mimeType: "model/gltf+json" }], externalAssets: [{ file: 0 }], nodes: [{ name: "A", externalAsset: 0 }] });
    const b = gltfJson({ files: [{ uri: "a.gltf", mimeType: "model/gltf+json" }], externalAssets: [{ file: 0 }], nodes: [{ name: "B", externalAsset: 0 }] });
    const loader = newLoader({ "a.gltf": a, "b.gltf": b });
    await expect(loader.parseAsync(a, "file:///virtual/")).rejects.toThrow(Gltf21Error);
    await expect(newLoader({ "a.gltf": a, "b.gltf": b }).parseAsync(a, "file:///virtual/")).rejects.toThrow(/cycle|deeper/);
  });
});

// Nested interactivity: parent sends public event "ping" at start; each nested
// asset instance receives it and moves ITS OWN node 0 (pointers resolve
// against the nested asset's own JSON/tables).
const types = [{ signature: "int" }, { signature: "float3" }];
const events = [{ id: "ping", values: { n: { type: 0, value: [0] } } }];
const parentGraph = {
  types,
  events,
  declarations: [{ op: "event/onStart" }, { op: "event/send" }],
  nodes: [
    { declaration: 0, flows: { out: { node: 1, socket: "in" } } },
    { declaration: 1, configuration: { event: { value: [0] } }, values: { n: { type: 0, value: [7] } } }
  ]
};
const childGraph = {
  types,
  events,
  declarations: [{ op: "event/receive" }, { op: "pointer/set" }],
  nodes: [
    { declaration: 0, configuration: { event: { value: [0] } }, flows: { out: { node: 1, socket: "in" } } },
    {
      declaration: 1,
      configuration: { pointer: { value: ["/nodes/0/translation"] }, type: { value: [1] } },
      values: { value: { type: 1, value: [0, 0, 5] } }
    }
  ]
};
const ext = (graph: object) => ({ extensionsUsed: ["KHR_interactivity"], extensions: { KHR_interactivity: { graphs: [graph] } } });

describe("external assets: per-instance nested engines on a shared EventBus", () => {
  it("both instances react to the parent's public event and keep their own pointer space", async () => {
    const child = gltfJson({ ...ext(childGraph), nodes: [{ name: "ChildRoot" }] });
    const parent = gltfJson({
      ...ext(parentGraph),
      scenes: [{ nodes: [0] }],
      files: [{ uri: dataUri("model/gltf+json", child), mimeType: "model/gltf+json" }],
      externalAssets: [{ file: 0 }],
      nodes: [
        { name: "Root", children: [1, 2], translation: [1, 1, 1] },
        { name: "X1", externalAsset: 0 },
        { name: "X2", externalAsset: 0 }
      ]
    });
    const gltf = await newLoader().parseAsync(parent, "");
    const host = new ThreeInteractivityHost({ gltf: gltf.parser.json, parser: gltf.parser, scene: gltf.scene });
    expect(host.nested.length).toBe(2);
    expect(host.bus?.size).toBe(3);
    host.start();
    host.tick(0.016);
    const x1 = gltf.scene.getObjectByName("X1")!.children[0];
    const x2 = gltf.scene.getObjectByName("X2")!.children[0];
    expect(x1.name).toBe("ChildRoot");
    expect(x1).not.toBe(x2);
    expect(x1.position.toArray()).toEqual([0, 0, 5]);
    expect(x2.position.toArray()).toEqual([0, 0, 5]);
    // parent's own node 0 (Root) was never touched by the nested pointer/set
    expect(gltf.scene.getObjectByName("Root")!.position.toArray()).toEqual([1, 1, 1]);
    host.dispose();
    expect(host.bus?.size).toBe(0);
  });

  it("a nested graph can exist while the root asset has none", async () => {
    const child = gltfJson({ ...ext(childGraph), nodes: [{ name: "ChildRoot" }] });
    const parent = gltfJson({
      files: [{ uri: dataUri("model/gltf+json", child), mimeType: "model/gltf+json" }],
      externalAssets: [{ file: 0 }],
      nodes: [{ name: "X", externalAsset: 0 }]
    });
    const gltf = await newLoader().parseAsync(parent, "");
    const host = new ThreeInteractivityHost({ gltf: gltf.parser.json, parser: gltf.parser, scene: gltf.scene });
    host.start();
    host.queueEvent({ type: "pointermove", x: 0, y: 0 });
    expect(host.nested.length).toBe(1);
  });
});
