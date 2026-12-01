// Optional wireframe debug helpers for glTF 2.1 node bounding volumes
// (box and sphere shapes only; the spec restricts bounding volumes to those).
// The data itself always lives in Object3D.userData.boundingVolume (see
// tables.ts); this file only draws it. Helpers are children of the owning
// node's Object3D, so they inherit the node transform, and stay in sync with
// pointer writes to /nodes/{}/boundingVolume/* and /shapes/{}/... through
// IndexTables.onBoundingVolumeChange.
import * as THREE from "three";
import type { BoundingVolumeInfo, IndexTables } from "./tables.js";

export type BoundingVolumeHelperOptions = {
  color?: THREE.ColorRepresentation;
  // Initial visibility of every helper (default true).
  visible?: boolean;
};

export type BoundingVolumeHelpers = {
  // helper Object3D per node index (only box/sphere volumes)
  readonly helpers: ReadonlyMap<number, THREE.Object3D>;
  setVisible(visible: boolean): void;
  dispose(): void;
};

const HELPER_NAME = "gltfi-bounding-volume-helper";

function buildGeometry(bv: BoundingVolumeInfo): THREE.BufferGeometry | undefined {
  const shape = bv.shape;
  if (!shape) return undefined;
  if (shape.type === "box") {
    const [x = 1, y = 1, z = 1] = (shape.params.size as number[] | undefined) ?? [1, 1, 1];
    return new THREE.BoxGeometry(x, y, z);
  }
  if (shape.type === "sphere") {
    return new THREE.SphereGeometry((shape.params.radius as number | undefined) ?? 0.5, 16, 12);
  }
  return undefined;
}

export function createBoundingVolumeHelpers(tables: IndexTables, options: BoundingVolumeHelperOptions = {}): BoundingVolumeHelpers {
  const helpers = new Map<number, THREE.Object3D>();
  let visible = options.visible ?? true;
  const material = new THREE.LineBasicMaterial({ color: options.color ?? 0x00ff88, depthTest: false });

  const sync = (nodeIndex: number) => {
    const bv = tables.boundingVolumes.get(nodeIndex);
    const owner = tables.nodeByIndex[nodeIndex];
    if (!bv || !owner) return;
    let helper = helpers.get(nodeIndex) as THREE.LineSegments | undefined;
    const geometry = buildGeometry(bv);
    if (!geometry) {
      if (helper) {
        helper.removeFromParent();
        helper.geometry.dispose();
        helpers.delete(nodeIndex);
      }
      return;
    }
    const wire = new THREE.WireframeGeometry(geometry);
    geometry.dispose();
    if (!helper) {
      helper = new THREE.LineSegments(wire, material);
      helper.name = HELPER_NAME;
      helper.userData.gltfiDebugHelper = true;
      helper.raycast = () => {}; // never pickable
      helpers.set(nodeIndex, helper);
      owner.add(helper);
    } else {
      helper.geometry.dispose();
      helper.geometry = wire;
    }
    helper.visible = visible;
    helper.position.fromArray(bv.translation);
    helper.quaternion.fromArray(bv.rotation);
    helper.scale.fromArray(bv.scale);
  };

  for (const nodeIndex of tables.boundingVolumes.keys()) {
    sync(nodeIndex);
  }
  const unsubscribe = tables.onBoundingVolumeChange(sync);

  return {
    helpers,
    setVisible(next) {
      visible = next;
      for (const helper of helpers.values()) helper.visible = next;
    },
    dispose() {
      unsubscribe();
      for (const helper of helpers.values()) {
        helper.removeFromParent();
        (helper as THREE.LineSegments).geometry.dispose();
      }
      helpers.clear();
      material.dispose();
    }
  };
}
