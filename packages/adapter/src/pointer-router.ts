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
      object.visible = toBool(value);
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
      const texture = tables.getOrCloneTextureForWrite(Number(match[1]), "map");
      if (!texture) {
        diagnostics.recordNote(`pointer-router: no baseColorTexture for material index ${match[1]} (pointer ${match[0]})`);
        return;
      }
      const [x = 0, y = 0] = toNumberArray(value);
      texture.offset.set(x, y);
    }
  },
  {
    family: "/materials/*/pbrMetallicRoughness/baseColorTexture/extensions/KHR_texture_transform/scale",
    pattern: /^\/materials\/(\d+)\/pbrMetallicRoughness\/baseColorTexture\/extensions\/KHR_texture_transform\/scale$/,
    apply(tables, match, value, diagnostics) {
      const texture = tables.getOrCloneTextureForWrite(Number(match[1]), "map");
      if (!texture) {
        diagnostics.recordNote(`pointer-router: no baseColorTexture for material index ${match[1]} (pointer ${match[0]})`);
        return;
      }
      const [x = 1, y = 1] = toNumberArray(value);
      texture.repeat.set(x, y);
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
      const texture = tables.getOrCloneTextureForWrite(Number(match[1]), "map");
      if (!texture) {
        diagnostics.recordNote(`pointer-router: no baseColorTexture for material index ${match[1]} (pointer ${match[0]})`);
        return;
      }
      const [radians = 0] = toNumberArray(value);
      texture.rotation = radians;
    }
  }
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
