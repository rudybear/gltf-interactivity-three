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
import { minVersionAtLeast } from "@gltfi/runtime/gltf";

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

// M4: per-light spot-cone bookkeeping. glTF's KHR_lights_punctual stores
// innerConeAngle/outerConeAngle as two independent pointer-settable fields;
// three.js's SpotLight only exposes their COMBINATION (`angle` ==
// outerConeAngle, `penumbra` derived from both — see GLTFLoader.js's
// GLTFLightsExtension._loadLight: `penumbra = 1 - innerConeAngle/outerConeAngle`).
// A pointer/set touching just one of the two fields must not clobber the
// other, so this table remembers both raw angles per light index (seeded
// from the light's own GLTFLoader-applied angle/penumbra at build time) —
// see recomputeSpotCone below for the write-side of this.
export type SpotConeAngles = { innerConeAngle: number; outerConeAngle: number };

// glTF 2.1 core node visibility has two independent sources: the core
// `node.visible` property and the KHR_node_visibility extension. Effective
// visibility (Object3D.visible) is their logical AND (see
// INTEGRATION-NOTES.md); both default to true.
export type NodeVisibility = { core: boolean; ext: boolean };

// glTF 2.1 shape (root `shapes[]` entry) and node bounding volume as exposed
// on userData. `params` is the live `shapes[i][type]` object.
export type ShapeInfo = { index: number; type: string; params: Record<string, any>; name?: string };
export type BoundingVolumeInfo = {
  nodeIndex: number;
  shape: ShapeInfo | undefined;
  translation: [number, number, number];
  rotation: [number, number, number, number];
  scale: [number, number, number];
};

export class IndexTables {
  readonly nodeByIndex: THREE.Object3D[] = [];
  readonly nodeIndexByObject = new Map<THREE.Object3D, number>();
  readonly materialsByIndex: THREE.Material[][] = [];
  readonly morphMeshesByNode = new Map<number, THREE.Mesh[]>();
  readonly nodeState: NodeState[] = [];
  // KHR_lights_punctual: indexed by the LIGHT index (extensions.KHR_lights_punctual.lights[N]),
  // not the node index — see buildIndexTables's collectLight/light-association
  // walk below and this file's header comment on how a light Object3D relates
  // to its owning node's Object3D under GLTFLoader.
  readonly lightsByIndex: THREE.Light[] = [];
  // glTF cameras[N]: GLTFLoader clones the camera for every node that uses it
  // (GLTFParser._getNodeRef), so one glTF camera index fans out to a list of
  // THREE cameras. Found by a JSON walk of node.camera, like lightsByIndex.
  readonly camerasByIndex: THREE.Camera[][] = [];

  // Populated lazily by getOrCloneTextureForWrite: the FIRST KHR_texture_transform
  // write for a given (materialIndex, textureInfoKey) clones the shared texture
  // once and reassigns every fanout Material's slot(s) to that clone (see that
  // method's own comment) — subsequent writes reuse the same clone via this
  // cache instead of re-cloning (and instead of re-walking materialsByIndex)
  // every write.
  // glTF 2.1: mutable copy of root `shapes[]`, per-node bounding volumes,
  // and the semantic (2.1) JSON these were derived from.
  readonly shapes: Array<Record<string, any>> = [];
  readonly boundingVolumes = new Map<number, BoundingVolumeInfo>();
  readonly nodeVisibility: NodeVisibility[] = [];
  semanticJson: any;
  private readonly boundingVolumeListeners = new Set<(nodeIndex: number) => void>();

  getNodeVisibility(index: number): NodeVisibility {
    return this.nodeVisibility[index] ?? { core: true, ext: true };
  }

  // Which source a visibility write targets.
  setNodeVisible(index: number, source: "core" | "ext", visible: boolean): void {
    const next = { ...this.getNodeVisibility(index), [source]: visible };
    this.nodeVisibility[index] = next;
    const object = this.nodeByIndex[index];
    if (object) {
      object.visible = next.core && next.ext;
    }
  }

  onBoundingVolumeChange(listener: (nodeIndex: number) => void): () => void {
    this.boundingVolumeListeners.add(listener);
    return () => this.boundingVolumeListeners.delete(listener);
  }

  // Re-derives the BoundingVolumeInfo of `nodeIndex` (or of every node whose
  // bounding volume uses shape `shapeIndex`), mirrors it onto
  // Object3D.userData.boundingVolume and notifies debug-helper listeners.
  refreshBoundingVolume(nodeIndex: number): void {
    const bv = this.boundingVolumes.get(nodeIndex);
    const object = this.nodeByIndex[nodeIndex];
    if (!bv) {
      return;
    }
    const def = this.semanticJson?.nodes?.[nodeIndex]?.boundingVolume;
    bv.shape = typeof def?.shape === "number" ? this.shapeInfo(def.shape) : undefined;
    if (object) {
      object.userData.boundingVolume = bv;
    }
    for (const listener of this.boundingVolumeListeners) {
      listener(nodeIndex);
    }
  }

  refreshShape(shapeIndex: number): void {
    for (const [nodeIndex, bv] of this.boundingVolumes) {
      if (bv.shape?.index === shapeIndex) {
        this.refreshBoundingVolume(nodeIndex);
      }
    }
  }

  shapeInfo(index: number): ShapeInfo | undefined {
    const def = this.shapes[index];
    if (!def || typeof def.type !== "string") {
      return undefined;
    }
    if (!def[def.type] || typeof def[def.type] !== "object") {
      def[def.type] = {};
    }
    return { index, type: def.type, params: def[def.type], name: def.name };
  }

  private readonly transformTextureCache = new Map<string, THREE.Texture>();
  private readonly spotConeAngles = new Map<number, SpotConeAngles>();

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

  // `light` is the THREE.Light instance GLTFLoader's own KHR_lights_punctual
  // extension created for glTF light index `index` (root
  // extensions.KHR_lights_punctual.lights[index]) — see buildIndexTables's
  // findLightInNodeSubtree. Seeds spotConeAngles from whatever GLTFLoader
  // already computed (angle/penumbra), reversing its own formula, so a FIRST
  // pointer/set touching only one of inner/outerConeAngle has a correct
  // starting point for the other rather than silently defaulting to 0.
  setLight(index: number, light: THREE.Light): void {
    this.lightsByIndex[index] = light;
    const spot = light as unknown as { isSpotLight?: boolean; angle?: number; penumbra?: number };
    if (spot.isSpotLight) {
      const outerConeAngle = spot.angle ?? Math.PI / 4;
      const penumbra = spot.penumbra ?? 0;
      const innerConeAngle = outerConeAngle > 0 ? outerConeAngle * (1 - penumbra) : 0;
      this.spotConeAngles.set(index, { innerConeAngle, outerConeAngle });
    }
  }

  getSpotConeAngles(index: number): SpotConeAngles {
    return this.spotConeAngles.get(index) ?? { innerConeAngle: 0, outerConeAngle: Math.PI / 4 };
  }

  setSpotConeAngles(index: number, patch: Partial<SpotConeAngles>): SpotConeAngles {
    const next = { ...this.getSpotConeAngles(index), ...patch };
    this.spotConeAngles.set(index, next);
    return next;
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

  // KHR_texture_transform pointer writes are scoped to a material index + a
  // "texture info" (e.g. "baseColorTexture", "metallicRoughnessTexture"),
  // but three.js caches/shares actual Texture instances across every
  // material/node that happens to reference the same image+sampler (see
  // GLTFLoader.js's textureCache). Mutating `.offset`/`.repeat`/`.rotation`
  // on a shared Texture in place would leak the transform onto every OTHER
  // material/node using that same texture — so on the first transform write
  // for a given (materialIndex, textureInfoKey) we clone the texture once
  // and repoint every fanout Material's listed `slots` (the
  // materialsByIndex[materialIndex] clone-array) at that one clone. Later
  // writes to the same (materialIndex, textureInfoKey) reuse the cached
  // clone directly.
  //
  // `slots` is >1 entry for a texture INFO that GLTFLoader fans out across
  // more than one three.js material property from the SAME glTF source
  // (metallicRoughnessTexture -> both `metalnessMap` and `roughnessMap`,
  // see GLTFLoader.js's SGMaterial/loadMaterial: two `assignTexture` calls
  // against the one glTF textureInfo, both resolving to the same cached
  // Texture instance) — every listed slot gets repointed at the SAME clone,
  // not one clone each, so offset/scale/rotation stay in sync between them.
  getOrCloneTextureForWrite(materialIndex: number, textureInfoKey: string, slots: readonly string[]): THREE.Texture | undefined {
    const key = `${materialIndex}:${textureInfoKey}`;
    const cached = this.transformTextureCache.get(key);
    if (cached) {
      return cached;
    }
    const materials = this.materialsByIndex[materialIndex];
    if (!materials || materials.length === 0) {
      return undefined;
    }
    const firstMaterial = materials[0] as unknown as Record<string, THREE.Texture | null>;
    const original = slots.map((slot) => firstMaterial[slot]).find((texture): texture is THREE.Texture => Boolean(texture));
    if (!original) {
      return undefined;
    }
    const clone = original.clone();
    clone.needsUpdate = true;
    for (const material of materials) {
      const materialWithSlots = material as unknown as Record<string, THREE.Texture | null>;
      let touched = false;
      for (const slot of slots) {
        if (materialWithSlots[slot] === original) {
          materialWithSlots[slot] = clone;
          touched = true;
        }
      }
      if (touched) {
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

// Finds the THREE.Light GLTFLoader attached for `nodeRoot`'s own
// KHR_lights_punctual node extension, without wandering into a CHILD node's
// own subtree (same boundary rule as collectMorphMeshes above). Per
// GLTFLoader.js's GLTFParser.loadNode: when a node's ONLY attachment is a
// light (no mesh/camera on the same node), the light Object3D itself BECOMES
// the node's Object3D (`node = objects[0]`) rather than being added as a
// child — so `nodeRoot` may itself be the light. Otherwise (a node with a
// light plus something else — a Group fanout) the light is a direct child.
// Either way we never need to search past one level, since GLTFLoader never
// attaches more than one light per node (a node's KHR_lights_punctual
// extension has exactly one `light` index).
function findLightInNodeSubtree(nodeRoot: THREE.Object3D, nodeIndexByObject: Map<THREE.Object3D, number>): THREE.Light | undefined {
  if ((nodeRoot as unknown as { isLight?: boolean }).isLight) {
    return nodeRoot as unknown as THREE.Light;
  }
  for (const child of nodeRoot.children) {
    if (nodeIndexByObject.has(child)) {
      continue; // a different glTF node's own root — not part of this node's fanout
    }
    if ((child as unknown as { isLight?: boolean }).isLight) {
      return child as unknown as THREE.Light;
    }
  }
  return undefined;
}

// The THREE camera GLTFLoader attached for `nodeRoot`'s own `camera`: the node
// object itself when the camera is the node's only attachment, else a direct
// child that is not another glTF node's root (same rule as findLightInNodeSubtree).
function findCameraInNodeSubtree(nodeRoot: THREE.Object3D, nodeIndexByObject: Map<THREE.Object3D, number>): THREE.Camera | undefined {
  const isCamera = (o: THREE.Object3D) => (o as unknown as { isCamera?: boolean }).isCamera === true;
  if (isCamera(nodeRoot)) return nodeRoot as THREE.Camera;
  for (const child of nodeRoot.children) {
    if (!nodeIndexByObject.has(child) && isCamera(child)) return child as THREE.Camera;
  }
  return undefined;
}

// Builds an IndexTables from a just-parsed GLTFLoader scene. `scene` is the
// `result.scene` a plugin's afterRoot(result) hook receives; `parser` is the
// hook-registration callback's own `parser` argument (see plugin.ts).
export function buildIndexTables(parser: GLTFParserLike, scene: THREE.Object3D | undefined, semanticJson?: any): IndexTables {
  const tables = new IndexTables();
  tables.semanticJson = semanticJson ?? parser.json;
  if (!scene) {
    return tables;
  }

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

  const semantic = tables.semanticJson;
  // Original 2.1 node definitions (core `visible`, boundingVolume,
  // externalAsset live here); the loader-visible JSON is down-leveled.
  const nodeDefs: any[] = Array.isArray(semantic?.nodes) ? semantic.nodes : Array.isArray(parser.json?.nodes) ? parser.json.nodes : [];
  const coreActive = minVersionAtLeast(semantic, "2.1");

  // KHR_lights_punctual: `lightByIndex` is keyed by the LIGHT index (the
  // pointer family this repo routes — /extensions/KHR_lights_punctual/lights/{N}/...
  // — addresses the root lights[] array, not a node), read straight from
  // parser.json's own node extensions rather than parser.associations (three's
  // GLTFLightsExtension does not register a `{lights: N}` association entry
  // for the Light objects it creates — confirmed by reading GLTFLoader.js's
  // GLTFLightsExtension source — so this is a deliberate JSON-walk instead of
  // an association-table lookup, unlike every other table above).
  nodeDefs.forEach((nodeDef, nodeIndex) => {
    const lightIndex = nodeDef?.extensions?.KHR_lights_punctual?.light;
    if (typeof lightIndex !== "number") {
      return;
    }
    const nodeObject = tables.nodeByIndex[nodeIndex];
    if (!nodeObject) {
      return;
    }
    const light = findLightInNodeSubtree(nodeObject, tables.nodeIndexByObject);
    if (light) {
      tables.setLight(lightIndex, light);
    }
  });
  nodeDefs.forEach((nodeDef, nodeIndex) => {
    const cameraIndex = nodeDef?.camera;
    const nodeObject = tables.nodeByIndex[nodeIndex];
    if (typeof cameraIndex !== "number" || !nodeObject) return;
    const camera = findCameraInNodeSubtree(nodeObject, tables.nodeIndexByObject);
    if (camera) (tables.camerasByIndex[cameraIndex] ??= []).push(camera);
  });
  nodeDefs.forEach((nodeDef, index) => {
    const selectable = nodeDef?.extensions?.KHR_node_selectability?.selectable;
    const hoverable = nodeDef?.extensions?.KHR_node_hoverability?.hoverable;
    tables.setNodeState(index, {
      selectable: selectable === undefined ? true : Boolean(selectable),
      hoverable: hoverable === undefined ? true : Boolean(hoverable)
    });
  });

  // glTF 2.1: initial node visibility. three's GLTFLoader applies neither the
  // core `visible` nor KHR_node_visibility, so seed Object3D.visible here.
  nodeDefs.forEach((nodeDef, index) => {
    const core = coreActive && typeof nodeDef?.visible === "boolean" ? nodeDef.visible : true;
    const extValue = nodeDef?.extensions?.KHR_node_visibility?.visible;
    const ext = typeof extValue === "boolean" ? extValue : true;
    tables.nodeVisibility[index] = { core, ext };
    const object = tables.nodeByIndex[index];
    if (object && !(core && ext)) {
      object.visible = false;
    }
  });

  // glTF 2.1 shapes and bounding volumes (structural: present whenever the
  // JSON has them, regardless of minVersion).
  if (Array.isArray(semantic?.shapes)) {
    semantic.shapes.forEach((shape: any, i: number) => {
      tables.shapes[i] = structuredClone(shape);
    });
  }
  nodeDefs.forEach((nodeDef, nodeIndex) => {
    const bv = nodeDef?.boundingVolume;
    if (!bv || typeof bv !== "object") {
      return;
    }
    tables.boundingVolumes.set(nodeIndex, {
      nodeIndex,
      shape: undefined,
      translation: Array.isArray(bv.translation) ? (bv.translation.slice(0, 3) as [number, number, number]) : [0, 0, 0],
      rotation: Array.isArray(bv.rotation) ? (bv.rotation.slice(0, 4) as [number, number, number, number]) : [0, 0, 0, 1],
      scale: Array.isArray(bv.scale) ? (bv.scale.slice(0, 3) as [number, number, number]) : [1, 1, 1]
    });
    tables.refreshBoundingVolume(nodeIndex);
  });

  return tables;
}
