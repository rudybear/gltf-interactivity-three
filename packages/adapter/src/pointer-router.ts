// Table of {pattern, apply} rows dispatching a resolved KHR_interactivity
// pointer-set (e.g. "/nodes/3/translation", already template-substituted by
// the interpreter — see packages/runtime/src/interpreter.ts's
// buildEffectivePointer) onto real three.js scene-graph state. This is the
// M1 MUST-HAVE family set (covers all 13 glTF-Test-Assets-Interactivity
// showcase Models — see the plan's exploration notes); nice-to-have families
// (full PBR factors, lights, other transform slots) land in M4.
//
// Every row's `value` parameter is whatever the interpreter handed
// `SceneAdapter.applyPointer` — number, boolean, number[], or boolean[] (see
// packages/runtime/src/host.ts's SceneAdapter type) — never something
// pre-normalized for us. Any pointer matching no row is recorded (family-
// normalized) in `diagnostics` rather than silently dropped.
import * as THREE from "three";
import type { DiagnosticsRecorder } from "./diagnostics.js";
import type { IndexTables } from "./tables.js";

export type PointerValue = number[] | boolean[] | number | boolean;

// F4 (see INTEGRATION-NOTES.md): the interpreter does not document, and does
// not consistently use, one single JS representation for a KHR_interactivity
// "bool"-typed pointer value — depending on which op produced it, a boolean
// pointer-set can arrive as a real `true`/`false`, or as the number `0`/`1`
// (from a "type" mismatch the interpreter tolerates rather than rejects; see
// packages/runtime/src/interpreter.ts's handlePointerSet -> pointerValueMatchesType).
// Every bool-family row below goes through this instead of `Boolean(value)`
// directly, so a numeric `0` (falsy already) and a numeric `1` both do the
// right thing, and so does an array-wrapped form of either.
function toBool(value: PointerValue): boolean {
  if (Array.isArray(value)) {
    return toBool(value[0] as number | boolean);
  }
  if (typeof value === "boolean") {
    return value;
  }
  return Number(value) !== 0;
}

function toNumberArray(value: PointerValue): number[] {
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "boolean" ? (item ? 1 : 0) : Number(item)));
  }
  if (typeof value === "boolean") {
    return [value ? 1 : 0];
  }
  return [Number(value)];
}

type RouterRow = {
  family: string;
  pattern: RegExp;
  apply(tables: IndexTables, match: RegExpExecArray, value: PointerValue, diagnostics: DiagnosticsRecorder): void;
};

function nodeOrWarn(tables: IndexTables, nodeIndex: number, diagnostics: DiagnosticsRecorder, pointer: string): THREE.Object3D | undefined {
  const object = tables.nodeByIndex[nodeIndex];
  if (!object) {
    diagnostics.recordNote(`pointer-router: no Object3D for node index ${nodeIndex} (pointer ${pointer})`);
  }
  return object;
}

// M4 helpers shared by the nice-to-have PBR/KHR_materials_*/lights rows
// below (factored out once the M1 must-have rows above stopped being the
// only callers — see each helper's own doc comment).

// Runs `fn` once per Material in `materialIndex`'s clone-array fanout
// (tables.materialsByIndex), recording a diagnostic note (not throwing, not
// silently no-oping) when the material index has no tracked materials at
// all — same "note, don't drop" discipline as nodeOrWarn above and the M1
// baseColorFactor row's own inline version of this loop.
function forEachMaterial(
  tables: IndexTables,
  materialIndex: number,
  diagnostics: DiagnosticsRecorder,
  pointer: string,
  fn: (material: THREE.Material) => void
): void {
  const materials = tables.materialsByIndex[materialIndex];
  if (!materials || materials.length === 0) {
    diagnostics.recordNote(`pointer-router: no materials for material index ${materialIndex} (pointer ${pointer})`);
    return;
  }
  for (const material of materials) {
    fn(material);
  }
}

// Writes a single-precision-float material property (metalness, roughness,
// emissiveIntensity, clearcoat, ior, ...) that may not exist on every
// Material subtype three.js's GLTFLoader can produce — e.g. `clearcoat` only
// exists once GLTFLoader has upgraded a material to MeshPhysicalMaterial
// (only happens when the glTF JSON itself carries KHR_materials_clearcoat).
// Records a diagnostic note instead of throwing/silently no-oping when the
// property is missing, mirroring forEachMaterial's own discipline.
function setNumberProp(material: THREE.Material, prop: string, value: PointerValue, diagnostics: DiagnosticsRecorder, pointer: string): void {
  if (!(prop in material)) {
    diagnostics.recordNote(`pointer-router: material lacks '${prop}' (pointer ${pointer})`);
    return;
  }
  const [num = 0] = toNumberArray(value);
  (material as unknown as Record<string, number>)[prop] = num;
}

// Same idea as setNumberProp, for a THREE.Color-typed material property
// (emissive, sheenColor, specularColor, ...). Always linear-space
// (THREE.LinearSRGBColorSpace) — every KHR_materials_* factor this repo
// routes uses glTF's own linear convention, matching each corresponding
// GLTFLoader.js extension class's own `setRGB(..., LinearSRGBColorSpace)`
// call at load time (see this file's per-row comments for the exact
// GLTFLoader.js class each mirrors).
function setColorProp(material: THREE.Material, prop: string, value: PointerValue, diagnostics: DiagnosticsRecorder, pointer: string): void {
  const color = (material as unknown as Record<string, THREE.Color | undefined>)[prop];
  if (!color) {
    diagnostics.recordNote(`pointer-router: material lacks '${prop}' (pointer ${pointer})`);
    return;
  }
  const [r = 1, g = 1, b = 1] = toNumberArray(value);
  color.setRGB(r, g, b, THREE.LinearSRGBColorSpace);
}

// iridescenceThicknessRange is a [min, max] array on the material; the glTF
// pointers address each end separately. Assigns a fresh array so clones
// sharing a source array never alias.
function setThicknessRangeEnd(material: THREE.Material, end: 0 | 1, value: PointerValue, diagnostics: DiagnosticsRecorder, pointer: string): void {
  const range = (material as unknown as { iridescenceThicknessRange?: number[] }).iridescenceThicknessRange;
  if (!range) {
    diagnostics.recordNote(`pointer-router: material lacks 'iridescenceThicknessRange' (pointer ${pointer})`);
    return;
  }
  const [num = 0] = toNumberArray(value);
  const next = [range[0] ?? 100, range[1] ?? 400];
  next[end] = num;
  (material as unknown as { iridescenceThicknessRange: number[] }).iridescenceThicknessRange = next;
}

function lightOrNote(tables: IndexTables, lightIndex: number, diagnostics: DiagnosticsRecorder, pointer: string): THREE.Light | undefined {
  const light = tables.lightsByIndex[lightIndex];
  if (!light) {
    diagnostics.recordNote(`pointer-router: no Light for light index ${lightIndex} (pointer ${pointer})`);
  }
  return light;
}

// glTF cameras -> THREE cameras (tables.camerasByIndex, one per node using the
// camera). Units: glTF yfov is radians, THREE fov degrees; orthographic xmag /
// ymag are half-extents (left/right = -/+xmag, bottom/top = -/+ymag). An
// infinite perspective zfar (glTF: undefined or Infinity) becomes GLTFLoader's
// own default far plane (2e6), as THREE has no infinite projection.
const INFINITE_ZFAR = 2e6;

function forEachCamera(
  tables: IndexTables,
  cameraIndex: number,
  kind: "perspective" | "orthographic",
  diagnostics: DiagnosticsRecorder,
  pointer: string,
  fn: (camera: THREE.PerspectiveCamera & THREE.OrthographicCamera) => void
): void {
  const cameras = tables.camerasByIndex[cameraIndex];
  if (!cameras || cameras.length === 0) {
    diagnostics.recordNote(`pointer-router: no Camera for camera index ${cameraIndex} (pointer ${pointer})`);
    return;
  }
  for (const camera of cameras) {
    const flags = camera as unknown as { isPerspectiveCamera?: boolean; isOrthographicCamera?: boolean };
    if (kind === "perspective" ? !flags.isPerspectiveCamera : !flags.isOrthographicCamera) {
      diagnostics.recordNote(`pointer-router: camera ${cameraIndex} is not a ${kind} camera (pointer ${pointer})`);
      continue;
    }
    fn(camera as THREE.PerspectiveCamera & THREE.OrthographicCamera);
    (camera as THREE.PerspectiveCamera).updateProjectionMatrix();
  }
}

function cameraRows(): RouterRow[] {
  const rows: RouterRow[] = [];
  const row = (kind: "perspective" | "orthographic", prop: string, set: (camera: THREE.PerspectiveCamera & THREE.OrthographicCamera, v: number) => void): void => {
    rows.push({
      family: `/cameras/*/${kind}/${prop}`,
      pattern: new RegExp(`^/cameras/(\\d+)/${kind}/${prop}$`),
      apply(tables, match, value, diagnostics) {
        const [v = 0] = toNumberArray(value);
        forEachCamera(tables, Number(match[1]), kind, diagnostics, match[0], (camera) => set(camera, v));
      }
    });
  };
  row("perspective", "yfov", (c, v) => { c.fov = (v * 180) / Math.PI; });
  row("perspective", "aspectRatio", (c, v) => { c.aspect = v; });
  row("perspective", "znear", (c, v) => { c.near = v; });
  row("perspective", "zfar", (c, v) => { c.far = Number.isFinite(v) ? v : INFINITE_ZFAR; });
  row("orthographic", "xmag", (c, v) => { c.left = -v; c.right = v; });
  row("orthographic", "ymag", (c, v) => { c.top = v; c.bottom = -v; });
  row("orthographic", "znear", (c, v) => { c.near = v; });
  row("orthographic", "zfar", (c, v) => { c.far = v; });
  return rows;
}

// Recomputes SpotLight.angle/.penumbra from the pair of raw glTF cone
// angles (see tables.ts's SpotConeAngles doc comment for why both are
// tracked independently) — mirrors GLTFLoader.js's own
// GLTFLightsExtension._loadLight conversion exactly:
//   angle = outerConeAngle
//   penumbra = 1 - innerConeAngle / outerConeAngle
// Guards outerConeAngle === 0 (matches nothing meaningful to divide by;
// GLTFLoader.js itself never produces that case since its own
// outerConeAngle default is Math.PI / 4, but a pointer/set could still
// drive it there) by leaving penumbra at 0 rather than producing NaN.
function applySpotConeAngles(light: { angle: number; penumbra: number }, angles: { innerConeAngle: number; outerConeAngle: number }): void {
  light.angle = angles.outerConeAngle;
  light.penumbra =
    angles.outerConeAngle > 0 ? Math.min(1, Math.max(0, 1 - angles.innerConeAngle / angles.outerConeAngle)) : 0;
}

// Every texture info gltf-interactivity's own packages/gltf/src/index.ts's
// resolveTextureInfoFromPointer supports, beyond baseColorTexture (routed
// by the M1 rows above already) — `pointerPrefix` is the JSON-pointer path
// segment (after "/materials/{materialIndex}/") up to and including the
// texture-info property name itself; `textureInfoKey` namespaces
// IndexTables' clone-cache (tables.ts's getOrCloneTextureForWrite) per
// texture info; `slots` lists every three.js Material property GLTFLoader.js
// fans this one glTF texture info out to (more than one for
// metallicRoughnessTexture — see getOrCloneTextureForWrite's own comment).
const TEXTURE_INFO_ROUTES: ReadonlyArray<{ pointerPrefix: string; textureInfoKey: string; slots: readonly string[] }> = [
  { pointerPrefix: "pbrMetallicRoughness/metallicRoughnessTexture", textureInfoKey: "metallicRoughnessTexture", slots: ["metalnessMap", "roughnessMap"] },
  { pointerPrefix: "normalTexture", textureInfoKey: "normalTexture", slots: ["normalMap"] },
  { pointerPrefix: "occlusionTexture", textureInfoKey: "occlusionTexture", slots: ["aoMap"] },
  { pointerPrefix: "emissiveTexture", textureInfoKey: "emissiveTexture", slots: ["emissiveMap"] },
  { pointerPrefix: "extensions/KHR_materials_clearcoat/clearcoatTexture", textureInfoKey: "clearcoatTexture", slots: ["clearcoatMap"] },
  {
    pointerPrefix: "extensions/KHR_materials_clearcoat/clearcoatRoughnessTexture",
    textureInfoKey: "clearcoatRoughnessTexture",
    slots: ["clearcoatRoughnessMap"]
  },
  { pointerPrefix: "extensions/KHR_materials_clearcoat/clearcoatNormalTexture", textureInfoKey: "clearcoatNormalTexture", slots: ["clearcoatNormalMap"] },
  { pointerPrefix: "extensions/KHR_materials_sheen/sheenColorTexture", textureInfoKey: "sheenColorTexture", slots: ["sheenColorMap"] },
  { pointerPrefix: "extensions/KHR_materials_sheen/sheenRoughnessTexture", textureInfoKey: "sheenRoughnessTexture", slots: ["sheenRoughnessMap"] },
  // GLTFLoader.js slot names: specularTexture -> specularIntensityMap,
  // specularColorTexture -> specularColorMap, transmissionTexture ->
  // transmissionMap, thicknessTexture -> thicknessMap, iridescenceTexture ->
  // iridescenceMap, iridescenceThicknessTexture -> iridescenceThicknessMap,
  // anisotropyTexture -> anisotropyMap.
  { pointerPrefix: "extensions/KHR_materials_specular/specularTexture", textureInfoKey: "specularTexture", slots: ["specularIntensityMap"] },
  { pointerPrefix: "extensions/KHR_materials_specular/specularColorTexture", textureInfoKey: "specularColorTexture", slots: ["specularColorMap"] },
  { pointerPrefix: "extensions/KHR_materials_transmission/transmissionTexture", textureInfoKey: "transmissionTexture", slots: ["transmissionMap"] },
  { pointerPrefix: "extensions/KHR_materials_volume/thicknessTexture", textureInfoKey: "thicknessTexture", slots: ["thicknessMap"] },
  { pointerPrefix: "extensions/KHR_materials_iridescence/iridescenceTexture", textureInfoKey: "iridescenceTexture", slots: ["iridescenceMap"] },
  {
    pointerPrefix: "extensions/KHR_materials_iridescence/iridescenceThicknessTexture",
    textureInfoKey: "iridescenceThicknessTexture",
    slots: ["iridescenceThicknessMap"]
  },
  { pointerPrefix: "extensions/KHR_materials_anisotropy/anisotropyTexture", textureInfoKey: "anisotropyTexture", slots: ["anisotropyMap"] }
];

// three.js composes texture UV transforms as T * S * R, glTF's
// KHR_texture_transform defines T * R * S. GLTFLoader (r186+) overrides
// `texture.matrix` with the glTF order whenever a rotation is present and
// turns matrixAutoUpdate off. Every offset/rotation/repeat write below goes
// through this helper so the matrix is rebuilt exactly as GLTFLoader builds
// it (rotation stored verbatim, no negation) from the mirrored fields.
function applyGltfTextureMatrix(texture: THREE.Texture): void {
  const c = Math.cos(texture.rotation);
  const s = Math.sin(texture.rotation);
  texture.matrix.set(
    texture.repeat.x * c, texture.repeat.y * s, texture.offset.x,
    -texture.repeat.x * s, texture.repeat.y * c, texture.offset.y,
    0, 0, 1
  );
  texture.matrixAutoUpdate = false;
}

// Generates the offset/scale/rotation RouterRow triple for one texture info
// — same apply-bodies as the M1 baseColorTexture rows above, parameterized
// instead of hand-repeated 9 more times. `pointerPrefix` segments are
// literal JSON-pointer path components (no regex metacharacters in any of
// TEXTURE_INFO_ROUTES' entries), so escaping "/" is the only transform
// needed to build each row's pattern.
function textureTransformRows(pointerPrefix: string, textureInfoKey: string, slots: readonly string[]): RouterRow[] {
  const escapedPrefix = pointerPrefix.replace(/\//g, "\\/");
  const familyBase = `/materials/*/${pointerPrefix}/extensions/KHR_texture_transform`;
  const patternBase = `^\\/materials\\/(\\d+)\\/${escapedPrefix}\\/extensions\\/KHR_texture_transform`;
  const noteFor = (materialIndex: string, pointer: string) =>
    `pointer-router: no ${textureInfoKey} for material index ${materialIndex} (pointer ${pointer})`;
  return [
    {
      family: `${familyBase}/offset`,
      pattern: new RegExp(`${patternBase}\\/offset$`),
      apply(tables, match, value, diagnostics) {
        const texture = tables.getOrCloneTextureForWrite(Number(match[1]), textureInfoKey, slots);
        if (!texture) {
          diagnostics.recordNote(noteFor(match[1], match[0]));
          return;
        }
        const [x = 0, y = 0] = toNumberArray(value);
        texture.offset.set(x, y);
        applyGltfTextureMatrix(texture);
      }
    },
    {
      family: `${familyBase}/scale`,
      pattern: new RegExp(`${patternBase}\\/scale$`),
      apply(tables, match, value, diagnostics) {
        const texture = tables.getOrCloneTextureForWrite(Number(match[1]), textureInfoKey, slots);
        if (!texture) {
          diagnostics.recordNote(noteFor(match[1], match[0]));
          return;
        }
        const [x = 1, y = 1] = toNumberArray(value);
        texture.repeat.set(x, y);
        applyGltfTextureMatrix(texture);
      }
    },
    {
      family: `${familyBase}/rotation`,
      pattern: new RegExp(`${patternBase}\\/rotation$`),
      apply(tables, match, value, diagnostics) {
        const texture = tables.getOrCloneTextureForWrite(Number(match[1]), textureInfoKey, slots);
        if (!texture) {
          diagnostics.recordNote(noteFor(match[1], match[0]));
          return;
        }
        const [radians = 0] = toNumberArray(value);
        texture.rotation = radians;
        applyGltfTextureMatrix(texture);
      }
    }
  ];
}

const ROUTER_TABLE: RouterRow[] = [
  {
    family: "/nodes/*/translation",
    pattern: /^\/nodes\/(\d+)\/translation$/,
    apply(tables, match, value, diagnostics) {
      const nodeIndex = Number(match[1]);
      const object = nodeOrWarn(tables, nodeIndex, diagnostics, match[0]);
      if (!object) return;
      object.position.fromArray(toNumberArray(value));
    }
  },
  {
    family: "/nodes/*/scale",
    pattern: /^\/nodes\/(\d+)\/scale$/,
    apply(tables, match, value, diagnostics) {
      const nodeIndex = Number(match[1]);
      const object = nodeOrWarn(tables, nodeIndex, diagnostics, match[0]);
      if (!object) return;
      object.scale.fromArray(toNumberArray(value));
    }
  },
  {
    // glTF node rotation is [x, y, z, w] — the same component order three.js's
    // Quaternion uses, so this is a direct assignment (no sign negation; see
    // the KHR_texture_transform rotation row below for the family where the
    // plan's exploration notes predicted a sign flip and this repo's source
    // read of three@0.185.0 did not confirm one).
    family: "/nodes/*/rotation",
    pattern: /^\/nodes\/(\d+)\/rotation$/,
    apply(tables, match, value, diagnostics) {
      const nodeIndex = Number(match[1]);
      const object = nodeOrWarn(tables, nodeIndex, diagnostics, match[0]);
      if (!object) return;
      const [x = 0, y = 0, z = 0, w = 1] = toNumberArray(value);
      object.quaternion.set(x, y, z, w);
    }
  },
  {
    // /nodes/N/matrix decomposes into position/quaternion/scale rather than
    // being stored verbatim, so later TRS pointer-sets on the same node keep
    // working (three.js recomputes the local matrix from those three
    // components every frame via Object3D.updateMatrix(), provided
    // matrixAutoUpdate stays true — the default — so we deliberately never
    // touch object.matrix or object.matrixAutoUpdate here).
    family: "/nodes/*/matrix",
    pattern: /^\/nodes\/(\d+)\/matrix$/,
    apply(tables, match, value, diagnostics) {
      const nodeIndex = Number(match[1]);
      const object = nodeOrWarn(tables, nodeIndex, diagnostics, match[0]);
      if (!object) return;
      const decomposed = new THREE.Matrix4().fromArray(toNumberArray(value));
      decomposed.decompose(object.position, object.quaternion, object.scale);
    }
  },
  {
    // Full morph-weights array write (whole-array semantics — see
    // packages/runtime/src/interpreter.ts's setPointerValue "weights" case).
    // Group fanout: a multi-primitive node's morph meshes are direct Mesh
    // children collected by tables.ts's collectMorphMeshes; every one of
    // them gets the same influence array (glTF has one weights array per
    // node/mesh, shared across all of that mesh's primitives).
    family: "/nodes/*/weights",
    pattern: /^\/nodes\/(\d+)\/weights$/,
    apply(tables, match, value, diagnostics) {
      const nodeIndex = Number(match[1]);
      const meshes = tables.morphMeshesByNode.get(nodeIndex);
      if (!meshes || meshes.length === 0) {
        diagnostics.recordNote(`pointer-router: no morph meshes for node index ${nodeIndex} (pointer ${match[0]})`);
        return;
      }
      const weights = toNumberArray(value);
      for (const mesh of meshes) {
        const influences = mesh.morphTargetInfluences;
        if (!influences) continue;
        for (let i = 0; i < influences.length; i += 1) {
          if (weights[i] !== undefined) {
            influences[i] = weights[i];
          }
        }
      }
    }
  },
  {
    // Single-index morph-weight write (M3 conformance-gate finding: the
    // KHR_interactivity corpus's pointer/get_set_morphtargets test issues
    // "/nodes/N/weights/I" pointer-sets, not only the whole-array
    // "/nodes/N/weights" form the row above handles — the interpreter's own
    // setPointerValue supports both index-qualified and whole-array writes
    // against the same node.weights slot. Without this row those single-
    // index writes silently fell through to the unknown-pointer diagnostic
    // and never reached morphTargetInfluences, even though the plan's M1
    // scope explicitly claims weights as a must-have, working family.
    family: "/nodes/*/weights/*",
    pattern: /^\/nodes\/(\d+)\/weights\/(\d+)$/,
    apply(tables, match, value, diagnostics) {
      const nodeIndex = Number(match[1]);
      const weightIndex = Number(match[2]);
      const meshes = tables.morphMeshesByNode.get(nodeIndex);
      if (!meshes || meshes.length === 0) {
        diagnostics.recordNote(`pointer-router: no morph meshes for node index ${nodeIndex} (pointer ${match[0]})`);
        return;
      }
      const [weight = 0] = toNumberArray(value);
      for (const mesh of meshes) {
        const influences = mesh.morphTargetInfluences;
        if (!influences || weightIndex >= influences.length) continue;
        influences[weightIndex] = weight;
      }
    }
  },
  {
    // KHR_node_visibility maps 1:1 onto Object3D.visible (three.js already
    // skips an invisible object's whole subtree during render/raycast, which
    // is exactly KHR_node_visibility's inherited semantics).
    family: "/nodes/*/extensions/KHR_node_visibility/visible",
    pattern: /^\/nodes\/(\d+)\/extensions\/KHR_node_visibility\/visible$/,
    apply(tables, match, value, diagnostics) {
      const nodeIndex = Number(match[1]);
      const object = nodeOrWarn(tables, nodeIndex, diagnostics, match[0]);
      if (!object) return;
      tables.setNodeVisible(nodeIndex, "ext", toBool(value));
    }
  },
  {
    // glTF 2.1 core `node.visible`. Effective Object3D.visible is
    // (core && KHR_node_visibility) — see IndexTables.setNodeVisible.
    family: "/nodes/*/visible",
    pattern: /^\/nodes\/(\d+)\/visible$/,
    apply(tables, match, value, diagnostics) {
      const nodeIndex = Number(match[1]);
      const object = nodeOrWarn(tables, nodeIndex, diagnostics, match[0]);
      if (!object) return;
      tables.setNodeVisible(nodeIndex, "core", toBool(value));
    }
  },
  {
    family: "/nodes/*/boundingVolume/translation",
    pattern: /^\/nodes\/(\d+)\/boundingVolume\/translation$/,
    apply(tables, match, value, diagnostics) {
      const bv = tables.boundingVolumes.get(Number(match[1]));
      if (!bv) return void diagnostics.recordNote(`pointer-router: node ${match[1]} has no boundingVolume (pointer ${match[0]})`);
      const [x = 0, y = 0, z = 0] = toNumberArray(value);
      bv.translation = [x, y, z];
      tables.refreshBoundingVolume(bv.nodeIndex);
    }
  },
  {
    family: "/nodes/*/boundingVolume/rotation",
    pattern: /^\/nodes\/(\d+)\/boundingVolume\/rotation$/,
    apply(tables, match, value, diagnostics) {
      const bv = tables.boundingVolumes.get(Number(match[1]));
      if (!bv) return void diagnostics.recordNote(`pointer-router: node ${match[1]} has no boundingVolume (pointer ${match[0]})`);
      const [x = 0, y = 0, z = 0, w = 1] = toNumberArray(value);
      bv.rotation = [x, y, z, w];
      tables.refreshBoundingVolume(bv.nodeIndex);
    }
  },
  {
    family: "/nodes/*/boundingVolume/scale",
    pattern: /^\/nodes\/(\d+)\/boundingVolume\/scale$/,
    apply(tables, match, value, diagnostics) {
      const bv = tables.boundingVolumes.get(Number(match[1]));
      if (!bv) return void diagnostics.recordNote(`pointer-router: node ${match[1]} has no boundingVolume (pointer ${match[0]})`);
      const [x = 1, y = 1, z = 1] = toNumberArray(value);
      bv.scale = [x, y, z];
      tables.refreshBoundingVolume(bv.nodeIndex);
    }
  },
  {
    // /shapes/{i}/<type>/<param>: the value is stored on the mutable shapes
    // copy (tables.shapes), mirrored to userData of every node whose bounding
    // volume uses that shape, and debug helpers are re-synced.
    family: "/shapes/*/*/*",
    pattern: /^\/shapes\/(\d+)\/(box|capsule|cylinder|plane|sphere)\/(size|height|radiusBottom|radiusTop|sizeX|sizeZ|radius)$/,
    apply(tables, match, value, diagnostics) {
      const shapeIndex = Number(match[1]);
      const shape = tables.shapes[shapeIndex];
      if (!shape) return void diagnostics.recordNote(`pointer-router: no shape ${shapeIndex} (pointer ${match[0]})`);
      if (!shape[match[2]] || typeof shape[match[2]] !== "object") shape[match[2]] = {};
      const arr = toNumberArray(value);
      shape[match[2]][match[3]] = match[3] === "size" ? arr.slice(0, 3) : arr[0];
      tables.refreshShape(shapeIndex);
    }
  },
  {
    // KHR_node_selectability/hoverability have no three.js counterpart —
    // three has no "unselectable object" concept — so the state lives in
    // IndexTables.nodeState and is consulted by picking.ts's eligibility
    // filter instead of touching the Object3D at all.
    family: "/nodes/*/extensions/KHR_node_selectability/selectable",
    pattern: /^\/nodes\/(\d+)\/extensions\/KHR_node_selectability\/selectable$/,
    apply(tables, match, value) {
      tables.setSelectable(Number(match[1]), toBool(value));
    }
  },
  {
    family: "/nodes/*/extensions/KHR_node_hoverability/hoverable",
    pattern: /^\/nodes\/(\d+)\/extensions\/KHR_node_hoverability\/hoverable$/,
    apply(tables, match, value) {
      tables.setHoverable(Number(match[1]), toBool(value));
    }
  },
  {
    // baseColorFactor is [r, g, b, a] in linear space (glTF's own metallic-
    // roughness convention) — Color.setRGB's explicit LinearSRGBColorSpace
    // argument makes that authoritative regardless of the renderer's/
    // scene's outputColorSpace, matching what GLTFLoader itself does when it
    // first parses this same field into material.color at load time. Alpha
    // drives material.opacity, and — see the "one-time transparent flip"
    // note — a<1 flips `material.transparent` on permanently, never back
    // off: WebGL material recompiles on a transparent-flag change are
    // expensive enough that flapping it every tick would be its own
    // performance bug, and no showcase asset needs alpha to round-trip back
    // above 1 mid-animation (accepted tradeoff, documented in the plan's
    // risk list).
    family: "/materials/*/pbrMetallicRoughness/baseColorFactor",
    pattern: /^\/materials\/(\d+)\/pbrMetallicRoughness\/baseColorFactor$/,
    apply(tables, match, value, diagnostics) {
      const materialIndex = Number(match[1]);
      const materials = tables.materialsByIndex[materialIndex];
      if (!materials || materials.length === 0) {
        diagnostics.recordNote(`pointer-router: no materials for material index ${materialIndex} (pointer ${match[0]})`);
        return;
      }
      const [r = 1, g = 1, b = 1, a = 1] = toNumberArray(value);
      for (const material of materials) {
        const colored = material as THREE.Material & { color?: THREE.Color; opacity: number };
        colored.color?.setRGB(r, g, b, THREE.LinearSRGBColorSpace);
        colored.opacity = a;
        if (a < 1 && !material.transparent) {
          material.transparent = true;
          material.needsUpdate = true;
        }
      }
    }
  },
  {
    family: "/materials/*/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/offset",
    pattern: /^\/materials\/(\d+)\/pbrMetallicRoughness\/baseColorTexture\/extensions\/KHR_texture_transform\/offset$/,
    apply(tables, match, value, diagnostics) {
      const texture = tables.getOrCloneTextureForWrite(Number(match[1]), "baseColorTexture", ["map"]);
      if (!texture) {
        diagnostics.recordNote(`pointer-router: no baseColorTexture for material index ${match[1]} (pointer ${match[0]})`);
        return;
      }
      const [x = 0, y = 0] = toNumberArray(value);
      texture.offset.set(x, y);
      applyGltfTextureMatrix(texture);
    }
  },
  {
    family: "/materials/*/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/scale",
    pattern: /^\/materials\/(\d+)\/pbrMetallicRoughness\/baseColorTexture\/extensions\/KHR_texture_transform\/scale$/,
    apply(tables, match, value, diagnostics) {
      const texture = tables.getOrCloneTextureForWrite(Number(match[1]), "baseColorTexture", ["map"]);
      if (!texture) {
        diagnostics.recordNote(`pointer-router: no baseColorTexture for material index ${match[1]} (pointer ${match[0]})`);
        return;
      }
      const [x = 1, y = 1] = toNumberArray(value);
      texture.repeat.set(x, y);
      applyGltfTextureMatrix(texture);
    }
  },
  {
    // See this file's header + the /nodes/*/rotation row: the plan's
    // exploration notes predicted three.js's GLTFLoader negates
    // KHR_texture_transform rotation's sign on load ("mirror on write").
    // Reading three@0.185.0's actual GLTFTextureTransformExtension.extendTexture
    // (examples/jsm/loaders/GLTFLoader.js) shows a direct, unnegated
    // assignment: `texture.rotation = transform.rotation`. We mirror THAT
    // (verified) behavior — no negation — and log the discrepancy from the
    // plan's notes in INTEGRATION-NOTES.md as an additional finding, since
    // none of the 13 showcase Models actually exercise a texture-rotation
    // pointer-set (only offset/scale are used, by Calculator), so this row
    // is exercised only by vitest, not by any real asset yet.
    family: "/materials/*/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/rotation",
    pattern: /^\/materials\/(\d+)\/pbrMetallicRoughness\/baseColorTexture\/extensions\/KHR_texture_transform\/rotation$/,
    apply(tables, match, value, diagnostics) {
      const texture = tables.getOrCloneTextureForWrite(Number(match[1]), "baseColorTexture", ["map"]);
      if (!texture) {
        diagnostics.recordNote(`pointer-router: no baseColorTexture for material index ${match[1]} (pointer ${match[0]})`);
        return;
      }
      const [radians = 0] = toNumberArray(value);
      texture.rotation = radians;
      applyGltfTextureMatrix(texture);
    }
  },

  // ---------------------------------------------------------------------
  // M4 nice-to-have families begin here. Derived from three sources: (1)
  // the plan's own M4 scope list, (2) reading gltf-interactivity's
  // packages/gltf/src/index.ts's resolveTextureInfoFromPointer (the
  // authoritative "which texture infos does this ecosystem's own reference
  // RenderScene support" list — bounds the KHR_texture_transform slot set
  // below to exactly that, deliberately not the wider set the conformance
  // corpus's pointer/set_and_get test happens to exercise, e.g.
  // KHR_materials_anisotropy/iridescence/volume/dispersion texture
  // transforms and factors are intentionally NOT routed here — they fall
  // through to the generic unknown-pointer diagnostic and are documented as
  // "unmapped by design" in INTEGRATION-NOTES.md), and (3) reading
  // three@0.185.0's actual GLTFLoader.js extension classes
  // (GLTFMaterialsEmissiveStrengthExtension/Clearcoat/Sheen/Transmission/
  // Ior/Specular/LightsExtension) for the exact three.js property names +
  // color-space/unit conventions each row below mirrors.
  // ---------------------------------------------------------------------

  {
    family: "/materials/*/pbrMetallicRoughness/metallicFactor",
    pattern: /^\/materials\/(\d+)\/pbrMetallicRoughness\/metallicFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "metalness", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/pbrMetallicRoughness/roughnessFactor",
    pattern: /^\/materials\/(\d+)\/pbrMetallicRoughness\/roughnessFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "roughness", value, diagnostics, match[0]);
      });
    }
  },
  {
    // Linear-space, matching baseColorFactor's own setRGB(..., LinearSRGBColorSpace)
    // row above and GLTFLoader.js's own materialParams.emissive assignment
    // (`new Color().setRGB(ef[0], ef[1], ef[2], LinearSRGBColorSpace)`).
    family: "/materials/*/emissiveFactor",
    pattern: /^\/materials\/(\d+)\/emissiveFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setColorProp(material, "emissive", value, diagnostics, match[0]);
      });
    }
  },
  {
    // glTF's normalTexture.scale is one scalar; three.js's normalScale is a
    // Vector2 (x/y independently scalable) but GLTFLoader.js's own load-time
    // conversion applies the SAME scalar to both components
    // (`materialParams.normalScale.set(scale, scale)`) — mirrored verbatim.
    family: "/materials/*/normalTexture/scale",
    pattern: /^\/materials\/(\d+)\/normalTexture\/scale$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        const normalScale = (material as unknown as Record<string, THREE.Vector2 | undefined>).normalScale;
        if (!normalScale) {
          diagnostics.recordNote(`pointer-router: material lacks 'normalScale' (pointer ${match[0]})`);
          return;
        }
        const [scale = 1] = toNumberArray(value);
        normalScale.set(scale, scale);
      });
    }
  },
  {
    // -> Material.aoMapIntensity, matching GLTFLoader.js's
    // `materialParams.aoMapIntensity = materialDef.occlusionTexture.strength`.
    family: "/materials/*/occlusionTexture/strength",
    pattern: /^\/materials\/(\d+)\/occlusionTexture\/strength$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "aoMapIntensity", value, diagnostics, match[0]);
      });
    }
  },
  {
    // -> Material.alphaTest, matching GLTFLoader.js's ALPHA_MODES.MASK
    // handling (`materialParams.alphaTest = materialDef.alphaCutoff ?? 0.5`).
    // A pointer/set here only makes sense once alphaMode is already MASK —
    // this row does not itself flip alphaMode/transparent, it only ever
    // writes the cutoff threshold (glTF has no runtime-settable "alphaMode"
    // pointer at all; it is a load-time-only material field).
    family: "/materials/*/alphaCutoff",
    pattern: /^\/materials\/(\d+)\/alphaCutoff$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "alphaTest", value, diagnostics, match[0]);
      });
    }
  },

  // --- KHR_materials_* factors (MeshPhysicalMaterial-only properties;
  // GLTFLoader.js only upgrades a material to MeshPhysicalMaterial when its
  // JSON actually carries one of these extensions, so every row below
  // duck-type-checks the property exists rather than assuming it — a
  // fanned-out clone array should always agree, but a defensive diagnostic
  // note costs nothing and catches a mismatched/partial material set). ---
  {
    // glTF 2.1 core `material.emissiveStrength` -> same three.js property the
    // KHR_materials_emissive_strength row below writes.
    family: "/materials/*/emissiveStrength",
    pattern: /^\/materials\/(\d+)\/emissiveStrength$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "emissiveIntensity", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_emissive_strength/emissiveStrength",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_emissive_strength\/emissiveStrength$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "emissiveIntensity", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_clearcoat/clearcoatFactor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_clearcoat\/clearcoatFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "clearcoat", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_clearcoat/clearcoatRoughnessFactor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_clearcoat\/clearcoatRoughnessFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "clearcoatRoughness", value, diagnostics, match[0]);
      });
    }
  },
  {
    // Linear-space, matching GLTFLoader.js's GLTFMaterialsSheenExtension
    // (`sheenColor.setRGB(..., LinearSRGBColorSpace)`).
    family: "/materials/*/extensions/KHR_materials_sheen/sheenColorFactor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_sheen\/sheenColorFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setColorProp(material, "sheenColor", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_sheen/sheenRoughnessFactor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_sheen\/sheenRoughnessFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "sheenRoughness", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_transmission/transmissionFactor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_transmission\/transmissionFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "transmission", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_ior/ior",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_ior\/ior$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "ior", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_specular/specularFactor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_specular\/specularFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        // glTF's specularFactor -> three.js's specularINTENSITY (not
        // "specular") — matches GLTFMaterialsSpecularExtension's
        // `materialParams.specularIntensity = extension.specularFactor`.
        setNumberProp(material, "specularIntensity", value, diagnostics, match[0]);
      });
    }
  },
  {
    // Linear-space, matching GLTFMaterialsSpecularExtension's
    // `specularColor.setRGB(..., LinearSRGBColorSpace)`.
    family: "/materials/*/extensions/KHR_materials_specular/specularColorFactor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_specular\/specularColorFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setColorProp(material, "specularColor", value, diagnostics, match[0]);
      });
    }
  },

  // --- Remaining KHR_materials_* factors (dispersion, clearcoat normal scale,
  // iridescence, volume, anisotropy). Property names mirror GLTFLoader.js's
  // GLTFMaterialsDispersion/Clearcoat/Iridescence/Volume/Anisotropy
  // extension classes. ---
  {
    family: "/materials/*/extensions/KHR_materials_dispersion/dispersion",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_dispersion\/dispersion$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "dispersion", value, diagnostics, match[0]);
      });
    }
  },
  {
    // GLTFLoader.js: clearcoatNormalScale.set(scale, scale).
    family: "/materials/*/extensions/KHR_materials_clearcoat/clearcoatNormalTexture/scale",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_clearcoat\/clearcoatNormalTexture\/scale$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        const scale = (material as unknown as Record<string, THREE.Vector2 | undefined>).clearcoatNormalScale;
        if (!scale) {
          diagnostics.recordNote(`pointer-router: material lacks 'clearcoatNormalScale' (pointer ${match[0]})`);
          return;
        }
        const [s = 1] = toNumberArray(value);
        scale.set(s, s);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_iridescence/iridescenceFactor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_iridescence\/iridescenceFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "iridescence", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_iridescence/iridescenceIor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_iridescence\/iridescenceIor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "iridescenceIOR", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_iridescence/iridescenceThicknessMinimum",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_iridescence\/iridescenceThicknessMinimum$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setThicknessRangeEnd(material, 0, value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_iridescence/iridescenceThicknessMaximum",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_iridescence\/iridescenceThicknessMaximum$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setThicknessRangeEnd(material, 1, value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_volume/attenuationColor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_volume\/attenuationColor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setColorProp(material, "attenuationColor", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_volume/attenuationDistance",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_volume\/attenuationDistance$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "attenuationDistance", value, diagnostics, match[0]);
      });
    }
  },
  {
    // glTF thicknessFactor -> three.js Material.thickness.
    family: "/materials/*/extensions/KHR_materials_volume/thicknessFactor",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_volume\/thicknessFactor$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "thickness", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_anisotropy/anisotropyStrength",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_anisotropy\/anisotropyStrength$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "anisotropy", value, diagnostics, match[0]);
      });
    }
  },
  {
    family: "/materials/*/extensions/KHR_materials_anisotropy/anisotropyRotation",
    pattern: /^\/materials\/(\d+)\/extensions\/KHR_materials_anisotropy\/anisotropyRotation$/,
    apply(tables, match, value, diagnostics) {
      forEachMaterial(tables, Number(match[1]), diagnostics, match[0], (material) => {
        setNumberProp(material, "anisotropyRotation", value, diagnostics, match[0]);
      });
    }
  },

  // --- KHR_lights_punctual (color/intensity/range/spot cone angles).
  // Pointer paths address the ROOT lights[] array by light index (verified
  // against the conformance corpus's own pointer/set_and_get test — its
  // graph literally targets
  // "/extensions/KHR_lights_punctual/lights/{lightIndex}/..."), resolved via
  // tables.lightsByIndex (built from parser.json node extensions — see
  // tables.ts's buildIndexTables/findLightInNodeSubtree). No showcase
  // Model's graph drives a light pointer today (checked via the same
  // static-graph scan this file's header describes for the must-have
  // families), so this family is exercised by pointer-router.test.ts and the
  // conformance subset, not yet by a real Model. ---
  {
    family: "/extensions/KHR_lights_punctual/lights/*/color",
    pattern: /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/color$/,
    apply(tables, match, value, diagnostics) {
      const light = lightOrNote(tables, Number(match[1]), diagnostics, match[0]);
      if (!light) return;
      const [r = 1, g = 1, b = 1] = toNumberArray(value);
      light.color.setRGB(r, g, b, THREE.LinearSRGBColorSpace);
    }
  },
  {
    // Direct assignment, no unit conversion — matches GLTFLoader.js's
    // GLTFLightsExtension._loadLight exactly
    // (`if (lightDef.intensity !== undefined) lightNode.intensity = lightDef.intensity;`),
    // even though three.js's own lighting model is otherwise physically
    // based (photometric units) — GLTFLoader does not attempt a
    // candela/lumen conversion on load, so a pointer/set shouldn't either.
    family: "/extensions/KHR_lights_punctual/lights/*/intensity",
    pattern: /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/intensity$/,
    apply(tables, match, value, diagnostics) {
      const light = lightOrNote(tables, Number(match[1]), diagnostics, match[0]);
      if (!light) return;
      const [intensity = 0] = toNumberArray(value);
      light.intensity = intensity;
    }
  },
  {
    // -> Light.distance. Only PointLight/SpotLight have a `.distance`
    // property (DirectionalLight has none — range is meaningless for a
    // directional light, matching the glTF spec's own "range" definition,
    // which only applies to point/spot); duck-typed rather than assumed.
    family: "/extensions/KHR_lights_punctual/lights/*/range",
    pattern: /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/range$/,
    apply(tables, match, value, diagnostics) {
      const light = lightOrNote(tables, Number(match[1]), diagnostics, match[0]);
      if (!light) return;
      if (!("distance" in light)) {
        diagnostics.recordNote(`pointer-router: light ${match[1]} has no 'distance' (not a point/spot light?) (pointer ${match[0]})`);
        return;
      }
      const [range = 0] = toNumberArray(value);
      (light as unknown as { distance: number }).distance = range;
    }
  },
  {
    family: "/extensions/KHR_lights_punctual/lights/*/spot/innerConeAngle",
    pattern: /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/spot\/innerConeAngle$/,
    apply(tables, match, value, diagnostics) {
      const lightIndex = Number(match[1]);
      const light = lightOrNote(tables, lightIndex, diagnostics, match[0]);
      if (!light || !(light as unknown as { isSpotLight?: boolean }).isSpotLight) {
        if (light) diagnostics.recordNote(`pointer-router: light ${lightIndex} is not a spot light (pointer ${match[0]})`);
        return;
      }
      const [innerConeAngle = 0] = toNumberArray(value);
      const angles = tables.setSpotConeAngles(lightIndex, { innerConeAngle });
      applySpotConeAngles(light as unknown as { angle: number; penumbra: number }, angles);
    }
  },
  {
    family: "/extensions/KHR_lights_punctual/lights/*/spot/outerConeAngle",
    pattern: /^\/extensions\/KHR_lights_punctual\/lights\/(\d+)\/spot\/outerConeAngle$/,
    apply(tables, match, value, diagnostics) {
      const lightIndex = Number(match[1]);
      const light = lightOrNote(tables, lightIndex, diagnostics, match[0]);
      if (!light || !(light as unknown as { isSpotLight?: boolean }).isSpotLight) {
        if (light) diagnostics.recordNote(`pointer-router: light ${lightIndex} is not a spot light (pointer ${match[0]})`);
        return;
      }
      const [outerConeAngle = Math.PI / 4] = toNumberArray(value);
      const angles = tables.setSpotConeAngles(lightIndex, { outerConeAngle });
      applySpotConeAngles(light as unknown as { angle: number; penumbra: number }, angles);
    }
  },

  // --- glTF cameras (perspective yfov/aspectRatio/znear/zfar, orthographic xmag/ymag/znear/zfar). ---
  ...cameraRows(),

  // --- Remaining KHR_texture_transform slots — every texture info the
  // sibling monorepo's packages/gltf/src/index.ts's own
  // resolveTextureInfoFromPointer covers, beyond the M1 baseColorTexture
  // rows above (metallicRoughnessTexture, normalTexture, occlusionTexture,
  // emissiveTexture, KHR_materials_clearcoat's 3 textures,
  // KHR_materials_sheen's 2 textures). Generated via textureTransformRows
  // rather than hand-repeated per row (see that helper + TEXTURE_INFO_ROUTES
  // above ROUTER_TABLE's own declaration for the exact
  // pointer-prefix/three.js-slot mapping each one uses). ---
  ...TEXTURE_INFO_ROUTES.flatMap((route) => textureTransformRows(route.pointerPrefix, route.textureInfoKey, route.slots))
];

export function applyPointer(tables: IndexTables, pointer: string, value: PointerValue, diagnostics: DiagnosticsRecorder): void {
  for (const row of ROUTER_TABLE) {
    const match = row.pattern.exec(pointer);
    if (match) {
      row.apply(tables, match, value, diagnostics);
      return;
    }
  }
  diagnostics.recordUnknownPointer(pointer, value);
}

// Exposed for tests/diagnostics tooling that want the family list without
// exercising the dispatcher (e.g. an M4 "which families exist at all" report).
export const ROUTER_FAMILIES: readonly string[] = ROUTER_TABLE.map((row) => row.family);
