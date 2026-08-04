// M4: buildIndexTables' KHR_lights_punctual association walk
// (tables.ts's findLightInNodeSubtree) wasn't exercised by any unit test
// before M4 — buildIndexTables as a whole was only covered end-to-end via a
// real GLTFLoader (gallery/conformance paths), which is fine for the M1
// scope but leaves the NEW light-association logic without loader-free
// coverage of its own. A minimal duck-typed GLTFParserLike (same shape
// plugin.ts/host.ts actually consume — see tables.ts's own GLTFParserLike
// doc comment on why this is intentionally NOT three's real GLTFParser
// type) is enough to drive buildIndexTables directly, no GLTFLoader
// involved.
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { buildIndexTables, type GLTFParserLike } from "../src/tables.js";

function fakeParser(json: any, associations: Array<[unknown, { nodes?: number; materials?: number }]>): GLTFParserLike {
  return { json, associations: new Map(associations) };
}

describe("buildIndexTables: KHR_lights_punctual association", () => {
  it("a node whose ONLY attachment is a light: the light IS the node's own Object3D (GLTFLoader's own collapsing rule)", () => {
    const light = new THREE.PointLight(0xffffff, 1);
    const scene = new THREE.Group();
    scene.add(light);

    const json = {
      nodes: [{ extensions: { KHR_lights_punctual: { light: 0 } } }]
    };
    const parser = fakeParser(json, [[light, { nodes: 0 }]]);

    const tables = buildIndexTables(parser, scene);
    expect(tables.nodeByIndex[0]).toBe(light);
    expect(tables.lightsByIndex[0]).toBe(light);
  });

  it("a node with a light AND other attachments (Group fanout): the light is found as a direct child, not the node root itself", () => {
    const light = new THREE.SpotLight(0xffffff, 1, 0, Math.PI / 6, 0.4);
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
    const group = new THREE.Group();
    group.add(mesh, light);

    const json = {
      nodes: [{ extensions: { KHR_lights_punctual: { light: 2 } } }]
    };
    const parser = fakeParser(json, [[group, { nodes: 0 }]]);

    const tables = buildIndexTables(parser, group);
    expect(tables.lightsByIndex[2]).toBe(light);
    // Spot cone state seeded from the light's OWN constructed angle/penumbra
    // (see IndexTables.setLight) — not left at the {0, PI/4} default.
    const angles = tables.getSpotConeAngles(2);
    expect(angles.outerConeAngle).toBeCloseTo(Math.PI / 6, 6);
    expect(angles.innerConeAngle).toBeCloseTo((Math.PI / 6) * (1 - 0.4), 6);
  });

  it("does not wander into a CHILD node's own subtree looking for a light that belongs to it", () => {
    const parentLight = new THREE.PointLight(0xffffff, 1);
    const childLight = new THREE.PointLight(0xffffff, 1);
    const parentGroup = new THREE.Group();
    const childGroup = new THREE.Group();
    childGroup.add(childLight);
    parentGroup.add(parentLight, childGroup);

    const json = {
      nodes: [{ extensions: { KHR_lights_punctual: { light: 0 } } }, { extensions: { KHR_lights_punctual: { light: 1 } } }]
    };
    const parser = fakeParser(json, [
      [parentGroup, { nodes: 0 }],
      [childGroup, { nodes: 1 }]
    ]);

    const tables = buildIndexTables(parser, parentGroup);
    expect(tables.lightsByIndex[0]).toBe(parentLight); // node 0's own light, found via its direct child
    expect(tables.lightsByIndex[1]).toBe(childLight); // node 1's own light, found via ITS traversal, not node 0's
  });

  it("nodes without a KHR_lights_punctual extension leave lightsByIndex empty", () => {
    const scene = new THREE.Group();
    const json = { nodes: [{}] };
    const parser = fakeParser(json, [[scene, { nodes: 0 }]]);
    const tables = buildIndexTables(parser, scene);
    expect(tables.lightsByIndex).toHaveLength(0);
  });
});
