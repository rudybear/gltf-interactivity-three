// Index tables mapping glTF collection indices (node/material/mesh) to the
// live three.js objects a GLTFLoader.parse() produced, plus the small bits
// of per-node interactivity state (selectable/hoverable) that have no
// native three.js counterpart. Built once per load, from `parser.associations`
// (three.js r185's own object<->glTF-index bookkeeping — see GLTFLoader.js's
// GLTFParser: every Object3D/Material/Texture it produces gets an entry like
// `{ nodes: 3 }` / `{ materials: 1 }` / `{ textures: 0 }`).
//
// Deliberately GLTFLoader-agnostic in shape: every field here is a plain
// array/Map of real three.js objects, and every setter is a plain method —
// so vitest can hand-build an IndexTables directly over real
// THREE.Object3D/Mesh/MeshStandardMaterial instances with no loader, no GL,
// and no parser object in sight (see test/tables.test.ts).
import * as THREE from "three";

export type NodeState = {
  selectable: boolean;
  hoverable: boolean;
};

// Minimal duck-typed slice of three.js's GLTFParser (examples/jsm/loaders/
// GLTFLoader.js) that buildIndexTables actually reads. Not imported from
// three's own types: three@0.185.0 ships zero .d.ts files for examples/jsm
// (JSDoc-only, see INTEGRATION-NOTES.md's additional-findings section), and
// depending on the exact shape of a third-party @types/three package here
// would make this file more fragile than duck-typing the two properties we
// use (`associations`, and `json` transitively via the caller).
export type GLTFAssociation = {
  nodes?: number;
  meshes?: number;
  materials?: number;
  textures?: number;
};

export type GLTFParserLike = {
  json: any;
  associations: Map<unknown, GLTFAssociation>;
};

export class IndexTables {
  readonly nodeByIndex: THREE.Object3D[] = [];
  readonly nodeIndexByObject = new Map<THREE.Object3D, number>();
  readonly materialsByIndex: THREE.Material[][] = [];
  readonly morphMeshesByNode = new Map<number, THREE.Mesh[]>();
  readonly nodeState: NodeState[] = [];

  // Populated lazily by getOrCloneTextureForWrite: the FIRST KHR_texture_transform
  // write for a given (materialIndex, slot) clones the shared texture once and
  // reassigns every fanout Material's slot to that clone (see that method's own
  // comment) — subsequent writes reuse the same clone via this cache instead of
  // re-cloning (and instead of re-walking materialsByIndex) every write.
  private readonly transformTextureCache = new Map<string, THREE.Texture>();

  setNode(index: number, object: THREE.Object3D): void {
    this.nodeByIndex[index] = object;
    this.nodeIndexByObject.set(object, index);
  }

  setMaterials(index: number, materials: THREE.Material[]): void {
    this.materialsByIndex[index] = materials;
  }

  setMorphMeshes(nodeIndex: number, meshes: THREE.Mesh[]): void {
    if (meshes.length > 0) {
      this.morphMeshesByNode.set(nodeIndex, meshes);
    }
  }

  setNodeState(index: number, state: NodeState): void {
    this.nodeState[index] = state;
  }

  getNodeState(index: number): NodeState {
    return this.nodeState[index] ?? { selectable: true, hoverable: true };
  }

  setSelectable(index: number, selectable: boolean): void {
    const current = this.getNodeState(index);
    this.nodeState[index] = { ...current, selectable };
  }

  setHoverable(index: number, hoverable: boolean): void {
    const current = this.getNodeState(index);
    this.nodeState[index] = { ...current, hoverable };
  }

  // KHR_texture_transform pointer writes are scoped to a material index +
  // texture slot (e.g. "baseColorTexture"), but three.js caches/shares actual
  // Texture instances across every material/node that happens to reference
  // the same image+sampler (see GLTFLoader.js's textureCache). Mutating
  // `.offset`/`.repeat`/`.rotation` on a shared Texture in place would leak
  // the transform onto every OTHER material/node using that same texture —
  // so on the first transform write for a given (materialIndex, slot) we
  // clone the texture once and repoint every fanout Material (the
  // materialsByIndex[materialIndex] clone-array) at that one clone. Later
  // writes to the same (materialIndex, slot) reuse the cached clone directly.
  getOrCloneTextureForWrite(materialIndex: number, slot: "map"): THREE.Texture | undefined {
    const key = `${materialIndex}:${slot}`;
    const cached = this.transformTextureCache.get(key);
    if (cached) {
      return cached;
    }
    const materials = this.materialsByIndex[materialIndex];
    if (!materials || materials.length === 0) {
      return undefined;
    }
    const original = (materials[0] as unknown as Record<string, THREE.Texture | null>)[slot];
    if (!original) {
      return undefined;
    }
    const clone = original.clone();
    clone.needsUpdate = true;
    for (const material of materials) {
      const materialWithSlot = material as unknown as Record<string, THREE.Texture | null>;
      if (materialWithSlot[slot] === original) {
        materialWithSlot[slot] = clone;
        material.needsUpdate = true;
      }
    }
    this.transformTextureCache.set(key, clone);
    return clone;
  }
}

// Recursively collects Mesh descendants of `root` that carry morph target
// influences, WITHOUT descending past any object that is itself a different
// glTF node (Group fanout for a multi-primitive mesh node keeps its
// per-primitive Mesh children unassociated with their own node index — only
// the Group/Mesh at the node's own root has a `nodes` association — but we
// still must not wander into an actual child *node*'s subtree looking for
// morph meshes that belong to it instead).
function collectMorphMeshes(root: THREE.Object3D, nodeIndexByObject: Map<THREE.Object3D, number>): THREE.Mesh[] {
  const meshes: THREE.Mesh[] = [];
  const visit = (object: THREE.Object3D, isRoot: boolean) => {
    if (!isRoot && nodeIndexByObject.has(object)) {
      return;
    }
    const mesh = object as THREE.Mesh;
    if ((mesh as unknown as { isMesh?: boolean }).isMesh && Array.isArray(mesh.morphTargetInfluences)) {
      meshes.push(mesh);
    }
    for (const child of object.children) {
      visit(child, false);
    }
  };
  visit(root, true);
  return meshes;
}

// Builds an IndexTables from a just-parsed GLTFLoader scene. `scene` is the
// `result.scene` a plugin's afterRoot(result) hook receives; `parser` is the
// hook-registration callback's own `parser` argument (see plugin.ts).
export function buildIndexTables(parser: GLTFParserLike, scene: THREE.Object3D): IndexTables {
  const tables = new IndexTables();

  scene.traverse((object) => {
    const association = parser.associations.get(object);
    if (association && typeof association.nodes === "number") {
      tables.setNode(association.nodes, object);
    }
  });

  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!(mesh as unknown as { isMesh?: boolean }).isMesh || !mesh.material) {
      return;
    }
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      const association = parser.associations.get(material);
      if (association && typeof association.materials === "number") {
        const existing = tables.materialsByIndex[association.materials] ?? [];
        if (!existing.includes(material)) {
          existing.push(material);
        }
        tables.setMaterials(association.materials, existing);
      }
    }
  });

  for (const [nodeIndex, object] of tables.nodeByIndex.entries()) {
    if (!object) {
      continue;
    }
    tables.setMorphMeshes(nodeIndex, collectMorphMeshes(object, tables.nodeIndexByObject));
  }

  const nodeDefs: any[] = Array.isArray(parser.json?.nodes) ? parser.json.nodes : [];
  nodeDefs.forEach((nodeDef, index) => {
    const selectable = nodeDef?.extensions?.KHR_node_selectability?.selectable;
    const hoverable = nodeDef?.extensions?.KHR_node_hoverability?.hoverable;
    tables.setNodeState(index, {
      selectable: selectable === undefined ? true : Boolean(selectable),
      hoverable: hoverable === undefined ? true : Boolean(hoverable)
    });
  });

  return tables;
}
