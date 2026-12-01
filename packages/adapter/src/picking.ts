// Pointer picking sits entirely OUTSIDE the interpreter: a host walks
// whatever hit-test result it likes, resolves it to a glTF node index, and
// reports the pick to ThreeInteractivityHost.select/hover — the runtime
// itself computes hover in/out transitions and select-event ancestor-chain
// bubbling on its own (see host.ts's hover() doc comment). This file owns
// exactly two host-side responsibilities the runtime does NOT: (1) turning a
// raycast hit into "which glTF node did we actually hit" (nearest ancestor
// with a node association — a hit Mesh for a multi-primitive node's morph
// child, say, isn't itself in nodeIndexByObject), and (2) pick-eligibility
// filtering (visibility walk + KHR_node_selectability/hoverability) — the
// plan calls this out explicitly: "host owns pick-eligibility filtering."
import type * as THREE from "three";
import type { IndexTables } from "./tables.js";

// One-method, bvh-swappable: a caller with e.g. three-mesh-bvh wired up can
// hand in a strategy that calls `object.geometry.boundsTree.raycast(...)`
// instead of the plain O(n) THREE.Raycaster.intersectObject walk, without
// touching anything else in this file.
export interface PickStrategy {
  raycast(raycaster: THREE.Raycaster, root: THREE.Object3D): THREE.Intersection[];
}

export class RaycasterPickStrategy implements PickStrategy {
  raycast(raycaster: THREE.Raycaster, root: THREE.Object3D): THREE.Intersection[] {
    return raycaster.intersectObject(root, true);
  }
}

export type PickHost = {
  select(nodeIndex: number, point: [number, number, number], rayOrigin?: [number, number, number]): void;
  hover(nodeIndex: number, point: [number, number, number]): void;
};

export type PickKind = "selectable" | "hoverable";

// glTF 2.1 external assets: nested asset instances own their node index
// space, so a hit inside one must be reported to THAT instance's host.
export type PickOwner = { tables: IndexTables; host: PickHost };

export class Picker {
  private lastHoverOwner: PickOwner | null = null;
  private readonly rootOwner: PickOwner;

  constructor(
    private readonly tables: IndexTables,
    private readonly host: PickHost,
    private readonly strategy: PickStrategy = new RaycasterPickStrategy(),
    // e.g. () => host.nestedPickOwners(); evaluated per pick
    private readonly nestedOwners: () => ReadonlyArray<PickOwner> = () => []
  ) {
    this.rootOwner = { tables, host };
  }

  // Walks up from the hit Object3D to the nearest ancestor (inclusive) that
  // IS a glTF node, per tables.nodeIndexByObject. Returns null if the hit
  // object isn't under any tracked node at all (e.g. a helper/gizmo the app
  // added to the scene that GLTFLoader never produced).
  private nearestNodeAncestor(object: THREE.Object3D): { nodeIndex: number; object: THREE.Object3D; owner: PickOwner } | null {
    let current: THREE.Object3D | null = object;
    const nested = this.nestedOwners();
    while (current) {
      // Nested instances first: their roots live under the parent's
      // externalAsset node, which is itself a parent-table node.
      for (const owner of nested) {
        const nestedIndex = owner.tables.nodeIndexByObject.get(current);
        if (nestedIndex !== undefined) {
          return { nodeIndex: nestedIndex, object: current, owner };
        }
      }
      const nodeIndex = this.tables.nodeIndexByObject.get(current);
      if (nodeIndex !== undefined) {
        return { nodeIndex, object: current, owner: this.rootOwner };
      }
      current = current.parent;
    }
    return null;
  }

  // Effective visibility: KHR_node_visibility is inherited (a hidden
  // ancestor hides its whole subtree), and three.js's own Object3D.visible
  // already IS inherited the same way at render/raycast time — but a
  // THREE.Raycaster.intersectObject(root, true) does NOT itself consult
  // `.visible` per docs (it still tests invisible objects' geometry), so we
  // walk the ancestor chain ourselves rather than relying on the raycast
  // call to have filtered anything out.
  private isEffectivelyVisible(object: THREE.Object3D): boolean {
    let current: THREE.Object3D | null = object;
    while (current) {
      if (!current.visible) {
        return false;
      }
      current = current.parent;
    }
    return true;
  }

  private eligible(owner: PickOwner, nodeIndex: number, object: THREE.Object3D, kind: PickKind): boolean {
    if (!this.isEffectivelyVisible(object)) {
      return false;
    }
    const state = owner.tables.getNodeState(nodeIndex);
    return kind === "selectable" ? state.selectable : state.hoverable;
  }

  private firstEligibleHit(
    hits: THREE.Intersection[],
    kind: PickKind
  ): { nodeIndex: number; owner: PickOwner; point: [number, number, number] } | null {
    for (const hit of hits) {
      const found = this.nearestNodeAncestor(hit.object);
      if (found && this.eligible(found.owner, found.nodeIndex, found.object, kind)) {
        return { nodeIndex: found.nodeIndex, owner: found.owner, point: hit.point.toArray() as [number, number, number] };
      }
    }
    return null;
  }

  pickAndHover(raycaster: THREE.Raycaster, root: THREE.Object3D): void {
    const hits = this.strategy.raycast(raycaster, root);
    const hit = this.firstEligibleHit(hits, "hoverable");
    if (hit) {
      if (this.lastHoverOwner && this.lastHoverOwner !== hit.owner) {
        this.lastHoverOwner.host.hover(-1, [NaN, NaN, NaN]);
      }
      this.lastHoverOwner = hit.owner;
      hit.owner.host.hover(hit.nodeIndex, hit.point);
    } else {
      if (this.lastHoverOwner && this.lastHoverOwner !== this.rootOwner) {
        this.lastHoverOwner.host.hover(-1, [NaN, NaN, NaN]);
      }
      this.lastHoverOwner = null;
      // Miss (or every hit was ineligible) — the runtime owns turning this
      // into hover-out events itself, we just have to actually report -1
      // rather than doing nothing (see host.ts's hover() doc comment).
      this.host.hover(-1, [NaN, NaN, NaN]);
    }
  }

  pickAndSelect(raycaster: THREE.Raycaster, root: THREE.Object3D, rayOrigin?: [number, number, number]): void {
    const hits = this.strategy.raycast(raycaster, root);
    const hit = this.firstEligibleHit(hits, "selectable");
    if (hit) {
      hit.owner.host.select(hit.nodeIndex, hit.point, rayOrigin);
    }
    // No "select(-1)" on a selection miss: nothing in the plan or the
    // interpreter's event/onSelect semantics calls for one (unlike hover,
    // which needs -1 to drive hover-out), so a miss here is simply a no-op.
  }
}
