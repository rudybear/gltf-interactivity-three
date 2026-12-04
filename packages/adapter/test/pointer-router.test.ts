// Loader-free: every IndexTables here is hand-built directly over real
// THREE.Object3D/Mesh/MeshStandardMaterial instances (three's scene-graph
// classes are plain JS — no WebGL context needed to construct/mutate them in
// Node), exercising pointer-router.ts's dispatch table without ever touching
// GLTFLoader. Covers every must-have router family from the plan, plus the
// boolean/numeric tolerance and clone-array/morph-Group fanout behaviors
// called out as load-bearing there.
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { DiagnosticsRecorder } from "../src/diagnostics.js";
import { applyPointer } from "../src/pointer-router.js";
import { IndexTables } from "../src/tables.js";

function makeTablesWithNode(index: number, object: THREE.Object3D): { tables: IndexTables; diagnostics: DiagnosticsRecorder } {
  const tables = new IndexTables();
  tables.setNode(index, object);
  return { tables, diagnostics: new DiagnosticsRecorder() };
}

describe("pointer-router: node TRS", () => {
  it("/nodes/N/translation writes Object3D.position", () => {
    const node = new THREE.Object3D();
    const { tables, diagnostics } = makeTablesWithNode(3, node);
    applyPointer(tables, "/nodes/3/translation", [1, 2, 3], diagnostics);
    expect(node.position.toArray()).toEqual([1, 2, 3]);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });

  it("/nodes/N/scale writes Object3D.scale", () => {
    const node = new THREE.Object3D();
    const { tables, diagnostics } = makeTablesWithNode(0, node);
    applyPointer(tables, "/nodes/0/scale", [2, 2, 2], diagnostics);
    expect(node.scale.toArray()).toEqual([2, 2, 2]);
  });

  it("/nodes/N/rotation sets the quaternion directly, matching glTF's [x,y,z,w] order with no sign negation", () => {
    const node = new THREE.Object3D();
    const { tables, diagnostics } = makeTablesWithNode(0, node);
    // 90 degrees about Y.
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    applyPointer(tables, "/nodes/0/rotation", [q.x, q.y, q.z, q.w], diagnostics);
    expect(node.quaternion.x).toBeCloseTo(q.x, 6);
    expect(node.quaternion.y).toBeCloseTo(q.y, 6);
    expect(node.quaternion.z).toBeCloseTo(q.z, 6);
    expect(node.quaternion.w).toBeCloseTo(q.w, 6);
  });

  it("/nodes/N/matrix decomposes into position/quaternion/scale so later TRS writes keep working", () => {
    const node = new THREE.Object3D();
    const { tables, diagnostics } = makeTablesWithNode(0, node);
    const position = new THREE.Vector3(5, 6, 7);
    const quaternion = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 4);
    const scale = new THREE.Vector3(2, 3, 4);
    const matrix = new THREE.Matrix4().compose(position, quaternion, scale);

    applyPointer(tables, "/nodes/0/matrix", matrix.toArray(), diagnostics);

    expect(node.position.x).toBeCloseTo(5, 6);
    expect(node.position.y).toBeCloseTo(6, 6);
    expect(node.position.z).toBeCloseTo(7, 6);
    expect(node.scale.x).toBeCloseTo(2, 6);
    expect(node.scale.y).toBeCloseTo(3, 6);
    expect(node.scale.z).toBeCloseTo(4, 6);
    expect(node.quaternion.x).toBeCloseTo(quaternion.x, 6);

    // A later plain-TRS write on the same node must still work (this is the
    // whole point of decomposing rather than storing a raw matrix).
    applyPointer(tables, "/nodes/0/translation", [10, 11, 12], diagnostics);
    expect(node.position.toArray()).toEqual([10, 11, 12]);
  });
});

describe("pointer-router: KHR_node_visibility/selectability/hoverability", () => {
  it("/nodes/N/extensions/KHR_node_visibility/visible sets Object3D.visible from a real boolean", () => {
    const node = new THREE.Object3D();
    node.visible = true;
    const { tables, diagnostics } = makeTablesWithNode(0, node);
    applyPointer(tables, "/nodes/0/extensions/KHR_node_visibility/visible", false, diagnostics);
    expect(node.visible).toBe(false);
  });

  // F4: boolean pointer-set values are not guaranteed to arrive as real
  // booleans — the interpreter tolerates a numeric 0/1 for a bool-typed
  // pointer too. Every bool-family router row must treat both the same.
  it("tolerates 0/1 numbers wherever a boolean is expected (F4)", () => {
    const node = new THREE.Object3D();
    node.visible = true;
    const { tables, diagnostics } = makeTablesWithNode(0, node);
    applyPointer(tables, "/nodes/0/extensions/KHR_node_visibility/visible", 0, diagnostics);
    expect(node.visible).toBe(false);
    applyPointer(tables, "/nodes/0/extensions/KHR_node_visibility/visible", 1, diagnostics);
    expect(node.visible).toBe(true);
    // Array-wrapped forms too (SceneAdapter.applyPointer's value union allows it).
    applyPointer(tables, "/nodes/0/extensions/KHR_node_visibility/visible", [0], diagnostics);
    expect(node.visible).toBe(false);
  });

  it("/nodes/N/extensions/KHR_node_selectability/selectable and .../hoverability/hoverable update nodeState, not the Object3D", () => {
    const node = new THREE.Object3D();
    const { tables, diagnostics } = makeTablesWithNode(2, node);
    expect(tables.getNodeState(2)).toEqual({ selectable: true, hoverable: true });

    applyPointer(tables, "/nodes/2/extensions/KHR_node_selectability/selectable", false, diagnostics);
    expect(tables.getNodeState(2)).toEqual({ selectable: false, hoverable: true });

    applyPointer(tables, "/nodes/2/extensions/KHR_node_hoverability/hoverable", 0, diagnostics);
    expect(tables.getNodeState(2)).toEqual({ selectable: false, hoverable: false });
  });
});

describe("pointer-router: /nodes/N/weights (morph Group fanout)", () => {
  function makeMorphMesh(influenceCount: number): THREE.Mesh {
    const geometry = new THREE.BufferGeometry();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
    mesh.morphTargetInfluences = new Array(influenceCount).fill(0);
    return mesh;
  }

  it("applies the same weights array to every morph mesh fanned out from a multi-primitive node", () => {
    const group = new THREE.Group();
    const meshA = makeMorphMesh(2);
    const meshB = makeMorphMesh(2);
    group.add(meshA, meshB);

    const tables = new IndexTables();
    tables.setNode(5, group);
    tables.setMorphMeshes(5, [meshA, meshB]);
    const diagnostics = new DiagnosticsRecorder();

    applyPointer(tables, "/nodes/5/weights", [0.25, 0.75], diagnostics);

    expect(meshA.morphTargetInfluences).toEqual([0.25, 0.75]);
    expect(meshB.morphTargetInfluences).toEqual([0.25, 0.75]);
  });

  it("records a diagnostic note (not a crash) when a node has no morph meshes", () => {
    const node = new THREE.Object3D();
    const { tables, diagnostics } = makeTablesWithNode(1, node);
    applyPointer(tables, "/nodes/1/weights", [1], diagnostics);
    expect(diagnostics.snapshot().notes.some((note) => note.includes("no morph meshes"))).toBe(true);
  });

  it("/nodes/N/weights/I writes a single influence index without touching the rest of the array", () => {
    const group = new THREE.Group();
    const meshA = makeMorphMesh(3);
    group.add(meshA);
    meshA.morphTargetInfluences = [0.1, 0.2, 0.3];

    const tables = new IndexTables();
    tables.setNode(9, group);
    tables.setMorphMeshes(9, [meshA]);
    const diagnostics = new DiagnosticsRecorder();

    applyPointer(tables, "/nodes/9/weights/1", 0.9, diagnostics);

    expect(meshA.morphTargetInfluences).toEqual([0.1, 0.9, 0.3]);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });
});

describe("pointer-router: baseColorFactor (clone-array fanout, linear color, opacity, one-time transparent flip)", () => {
  it("applies color+opacity to every Material clone sharing a material index", () => {
    const matA = new THREE.MeshStandardMaterial();
    const matB = new THREE.MeshStandardMaterial();
    const tables = new IndexTables();
    tables.setMaterials(0, [matA, matB]);
    const diagnostics = new DiagnosticsRecorder();

    applyPointer(tables, "/materials/0/pbrMetallicRoughness/baseColorFactor", [0.5, 0.25, 0.75, 1], diagnostics);

    for (const mat of [matA, matB]) {
      expect(mat.color.r).toBeCloseTo(0.5, 5);
      expect(mat.color.g).toBeCloseTo(0.25, 5);
      expect(mat.color.b).toBeCloseTo(0.75, 5);
      expect(mat.opacity).toBe(1);
    }
  });

  it("flips transparent on once when alpha drops below 1, and never flips it back off", () => {
    const mat = new THREE.MeshStandardMaterial();
    expect(mat.transparent).toBe(false);
    const tables = new IndexTables();
    tables.setMaterials(0, [mat]);
    const diagnostics = new DiagnosticsRecorder();

    applyPointer(tables, "/materials/0/pbrMetallicRoughness/baseColorFactor", [1, 1, 1, 0.4], diagnostics);
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeCloseTo(0.4, 5);
    // Material.needsUpdate is a write-only trigger (see three.js's Material —
    // setting it true bumps `.version`, reading it back is always undefined),
    // so "did the flip fire again" is observable via `.version` instead.
    const versionAfterFirstFlip = mat.version;

    applyPointer(tables, "/materials/0/pbrMetallicRoughness/baseColorFactor", [1, 1, 1, 1], diagnostics);
    expect(mat.transparent).toBe(true); // stays flipped even though alpha is back to opaque
    expect(mat.version).toBe(versionAfterFirstFlip); // no redundant recompile trigger on the second write
  });
});

describe("pointer-router: KHR_texture_transform on baseColorTexture (clone-on-first-write, shared-texture safety)", () => {
  it("clones a texture shared across the material-index fanout on first transform write, leaving the original untouched", () => {
    const sharedTexture = new THREE.Texture();
    const matA = new THREE.MeshStandardMaterial({ map: sharedTexture });
    const matB = new THREE.MeshStandardMaterial({ map: sharedTexture });
    const tables = new IndexTables();
    tables.setMaterials(0, [matA, matB]);
    const diagnostics = new DiagnosticsRecorder();

    applyPointer(tables, "/materials/0/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/offset", [0.1, 0.2], diagnostics);

    expect(matA.map).toBe(matB.map); // both fanout materials repointed at the SAME clone
    expect(matA.map).not.toBe(sharedTexture); // never mutated the original
    expect(sharedTexture.offset.toArray()).toEqual([0, 0]); // original is provably untouched
    expect(matA.map!.offset.toArray()).toEqual([0.1, 0.2]);
  });

  it("reuses the same clone across offset/scale/rotation writes instead of re-cloning each time", () => {
    const sharedTexture = new THREE.Texture();
    const mat = new THREE.MeshStandardMaterial({ map: sharedTexture });
    const tables = new IndexTables();
    tables.setMaterials(0, [mat]);
    const diagnostics = new DiagnosticsRecorder();

    applyPointer(tables, "/materials/0/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/offset", [0.1, 0.2], diagnostics);
    const clone = mat.map;
    applyPointer(tables, "/materials/0/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/scale", [2, 3], diagnostics);
    applyPointer(tables, "/materials/0/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/rotation", [Math.PI / 2], diagnostics);

    expect(mat.map).toBe(clone); // no second clone
    expect(mat.map!.offset.toArray()).toEqual([0.1, 0.2]);
    expect(mat.map!.repeat.toArray()).toEqual([2, 3]);
    // No sign negation (see pointer-router.ts's header comment: verified
    // against three@0.185.0's GLTFTextureTransformExtension source directly,
    // which assigns texture.rotation verbatim).
    expect(mat.map!.rotation).toBeCloseTo(Math.PI / 2, 6);
  });
});

describe("pointer-router: KHR_texture_transform matrix follows glTF T*R*S order (three r186+ GLTFLoader state)", () => {
  // Hand-built reference: glTF defines uv' = T * R * S * uv, with
  // R = [[c, s], [-s, c]] as GLTFLoader (r186+) writes it.
  function reference(offset: [number, number], rotation: number, scale: [number, number]): number[] {
    const c = Math.cos(rotation);
    const s = Math.sin(rotation);
    return [
      scale[0] * c, scale[1] * s, offset[0],
      -scale[0] * s, scale[1] * c, offset[1],
      0, 0, 1
    ].reduce<number[]>((acc, v) => acc.concat(v), []);
  }
  const rowMajor = (m: THREE.Matrix3): number[] => {
    const e = m.elements; // column-major
    return [e[0]!, e[3]!, e[6]!, e[1]!, e[4]!, e[7]!, e[2]!, e[5]!, e[8]!];
  };

  function loaderTexture(): THREE.Texture {
    // State as r187 GLTFLoader leaves a texture with a rotation.
    const tex = new THREE.Texture();
    tex.rotation = 0.3;
    tex.repeat.set(1, 1);
    tex.matrix.set(Math.cos(0.3), Math.sin(0.3), 0, -Math.sin(0.3), Math.cos(0.3), 0, 0, 0, 1);
    tex.matrixAutoUpdate = false;
    return tex;
  }

  const cases: Array<{ name: string; prefix: string; slot: "map" | "clearcoatMap" }> = [
    { name: "baseColorTexture", prefix: "pbrMetallicRoughness/baseColorTexture", slot: "map" },
    { name: "clearcoatTexture (generated rows)", prefix: "extensions/KHR_materials_clearcoat/clearcoatTexture", slot: "clearcoatMap" }
  ];
  for (const c of cases) {
    it(`${c.name}: offset, rotation and scale writes keep texture.matrix equal to T*R*S`, () => {
      const mat = new THREE.MeshPhysicalMaterial();
      (mat as unknown as Record<string, THREE.Texture>)[c.slot] = loaderTexture();
      const tables = new IndexTables();
      tables.setMaterials(0, [mat]);
      const diagnostics = new DiagnosticsRecorder();
      const base = `/materials/0/${c.prefix}/extensions/KHR_texture_transform`;
      const tex = () => (mat as unknown as Record<string, THREE.Texture>)[c.slot]!;

      applyPointer(tables, `${base}/offset`, [0.25, -0.5], diagnostics);
      expect(rowMajor(tex().matrix)).toEqual(
        reference([0.25, -0.5], 0.3, [1, 1]).map((v) => expect.closeTo(v, 6))
      );
      applyPointer(tables, `${base}/rotation`, [Math.PI / 2], diagnostics);
      applyPointer(tables, `${base}/scale`, [2, 3], diagnostics);

      const t = tex();
      expect(t.matrixAutoUpdate).toBe(false);
      expect(t.offset.toArray()).toEqual([0.25, -0.5]);
      expect(t.rotation).toBeCloseTo(Math.PI / 2, 6);
      expect(t.repeat.toArray()).toEqual([2, 3]);
      const got = rowMajor(t.matrix);
      const want = reference([0.25, -0.5], Math.PI / 2, [2, 3]);
      want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, 6));
      // Sanity: differs from three's own T*S*R matrix for non-uniform scale.
      const threeOrder = new THREE.Matrix3().setUvTransform(0.25, -0.5, 2, 3, Math.PI / 2, 0, 0);
      expect(rowMajor(threeOrder)[1]).not.toBeCloseTo(got[1]!, 3);
    });
  }
});

describe("pointer-router: unknown pointers", () => {
  it("records unhandled pointers family-normalized instead of throwing or silently dropping them", () => {
    const diagnostics = new DiagnosticsRecorder();
    const tables = new IndexTables();

    // /cameras/*/... is deliberately NOT routed (no camera table) (see
    // pointer-router.ts's "M4 nice-to-have families begin here" comment and
    // INTEGRATION-NOTES.md's "unmapped by design" note) — a genuine
    // still-unhandled family, unlike metallicFactor/roughnessFactor/etc.
    // which M4 added rows for.
    applyPointer(tables, "/cameras/3/perspective/yfov", 0.5, diagnostics);
    applyPointer(tables, "/cameras/9/perspective/yfov", 0.9, diagnostics);
    applyPointer(tables, "/nodes/1/mesh", 2, diagnostics);

    const { unknownPointers } = diagnostics.snapshot();
    const iridescence = unknownPointers.find(
      (entry) => entry.family === "/cameras/*/perspective/yfov"
    );
    expect(iridescence?.count).toBe(2); // two different material indices, one family bucket
    expect(unknownPointers.find((entry) => entry.family === "/nodes/*/mesh")).toBeTruthy();
  });

  it("still reports /materials/*/pbrMetallicRoughness/metallicFactor as unknown when the material index has no tracked materials (M4: route exists, but nothing to apply it to)", () => {
    // This is a "no materials for material index" diagnostic NOTE (a
    // different diagnostics channel — see diagnostics.ts), not an
    // unknown-pointer entry, precisely BECAUSE the family is now routed —
    // asserting that distinction here doubles as regression coverage that
    // the M4 metallicFactor row (see pointer-router.ts) is actually wired
    // into ROUTER_TABLE rather than silently falling through.
    const diagnostics = new DiagnosticsRecorder();
    const tables = new IndexTables();
    applyPointer(tables, "/materials/3/pbrMetallicRoughness/metallicFactor", 0.5, diagnostics);
    const { unknownPointers, notes } = diagnostics.snapshot();
    expect(unknownPointers.find((entry) => entry.family === "/materials/*/pbrMetallicRoughness/metallicFactor")).toBeUndefined();
    expect(notes.some((note) => note.includes("no materials for material index 3"))).toBe(true);
  });
});
