import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { DiagnosticsRecorder } from "../src/diagnostics.js";
import { applyPointer } from "../src/pointer-router.js";
import { buildIndexTables } from "../src/tables.js";
import { createBoundingVolumeHelpers } from "../src/bounding-volume.js";

function setup(json: any) {
  const scene = new THREE.Group();
  const assoc = new Map<unknown, any>();
  (json.nodes ?? []).forEach((n: any, i: number) => {
    const o = new THREE.Object3D();
    o.name = n.name ?? `n${i}`;
    assoc.set(o, { nodes: i });
    scene.add(o);
  });
  const mat = new THREE.MeshStandardMaterial();
  assoc.set(mat, { materials: 0 });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
  scene.add(mesh);
  const tables = buildIndexTables({ json, associations: assoc }, scene, json);
  // the Mesh isn't a node; register its material explicitly
  return { tables, scene, diagnostics: new DiagnosticsRecorder(), mat };
}

const json = {
  asset: { version: "2.1", minVersion: "2.1" },
  nodes: [
    { name: "a", visible: false },
    { name: "b", extensions: { KHR_node_visibility: { visible: false } } },
    { name: "c", boundingVolume: { shape: 0, translation: [0, 1, 0] } }
  ],
  shapes: [{ type: "box", box: { size: [1, 2, 3] } }, { type: "sphere", sphere: { radius: 0.5 } }]
};

describe("pointer router: glTF 2.1 families", () => {
  it("seeds initial visibility from core and extension", () => {
    const { tables } = setup(json);
    expect(tables.nodeByIndex[0].visible).toBe(false);
    expect(tables.nodeByIndex[1].visible).toBe(false);
    expect(tables.nodeByIndex[2].visible).toBe(true);
  });

  it("/nodes/N/visible writes Object3D.visible; effective = core && ext", () => {
    const { tables, diagnostics } = setup(json);
    applyPointer(tables, "/nodes/0/visible", true, diagnostics);
    expect(tables.nodeByIndex[0].visible).toBe(true);
    applyPointer(tables, "/nodes/1/visible", true, diagnostics);
    expect(tables.nodeByIndex[1].visible).toBe(false); // ext still false
    applyPointer(tables, "/nodes/1/extensions/KHR_node_visibility/visible", true, diagnostics);
    expect(tables.nodeByIndex[1].visible).toBe(true);
    applyPointer(tables, "/nodes/1/visible", false, diagnostics);
    expect(tables.nodeByIndex[1].visible).toBe(false);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });

  it("/materials/N/emissiveStrength writes emissiveIntensity", () => {
    const { tables, diagnostics, mat } = setup(json);
    tables.setMaterials(0, [mat]);
    applyPointer(tables, "/materials/0/emissiveStrength", 4, diagnostics);
    expect(mat.emissiveIntensity).toBe(4);
  });

  it("boundingVolume TRS and shape params update userData and the debug helper", () => {
    const { tables, diagnostics } = setup(json);
    const node = tables.nodeByIndex[2];
    expect(node.userData.boundingVolume.shape.type).toBe("box");
    expect(node.userData.boundingVolume.translation).toEqual([0, 1, 0]);
    const helpers = createBoundingVolumeHelpers(tables);
    const helper = helpers.helpers.get(2) as THREE.LineSegments;
    expect(helper.parent).toBe(node);
    expect(helper.position.toArray()).toEqual([0, 1, 0]);

    applyPointer(tables, "/nodes/2/boundingVolume/translation", [1, 2, 3], diagnostics);
    applyPointer(tables, "/nodes/2/boundingVolume/rotation", [0, 0, 0, 1], diagnostics);
    applyPointer(tables, "/nodes/2/boundingVolume/scale", [2, 2, 2], diagnostics);
    expect(node.userData.boundingVolume.translation).toEqual([1, 2, 3]);
    expect(helper.position.toArray()).toEqual([1, 2, 3]);
    expect(helper.scale.toArray()).toEqual([2, 2, 2]);

    applyPointer(tables, "/shapes/0/box/size", [4, 5, 6], diagnostics);
    expect(node.userData.boundingVolume.shape.params.size).toEqual([4, 5, 6]);
    helper.geometry.computeBoundingBox();
    expect(helper.geometry.boundingBox!.max.toArray()).toEqual([2, 2.5, 3]);
    helpers.setVisible(false);
    expect(helper.visible).toBe(false);
    helpers.dispose();
    expect(helper.parent).toBeNull();
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });
});
