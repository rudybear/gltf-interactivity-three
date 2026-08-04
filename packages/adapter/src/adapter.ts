// The SceneAdapter implementation itself: a thin wrapper handing every
// pointer-set to pointer-router.ts, plus (F3, see INTEGRATION-NOTES.md) three
// methods the runtime's SceneAdapter interface declares but never calls.
import type { SceneAdapter } from "@gltfi/runtime";
import type { DiagnosticsRecorder } from "./diagnostics.js";
import { applyPointer, type PointerValue } from "./pointer-router.js";
import type { IndexTables } from "./tables.js";

export class ThreeSceneAdapter implements SceneAdapter {
  constructor(
    private readonly tables: IndexTables,
    private readonly diagnostics: DiagnosticsRecorder
  ) {}

  // The only SceneAdapter method the interpreter actually calls (see
  // packages/runtime/src/host.ts's InteractivityRuntime — every
  // handlePointerSet-produced write goes through this one call, INCLUDING
  // the KHR_node_visibility/selectability/hoverability extension pointers;
  // there is no separate dispatch path for those).
  applyPointer(pointer: string, value: PointerValue): void {
    applyPointer(this.tables, pointer, value, this.diagnostics);
  }

  // F3 (see INTEGRATION-NOTES.md): InteractivityRuntime's SceneAdapter type
  // declares setNodeVisibility/setNodeSelectable/setNodeHoverable, but no
  // code path in packages/runtime/src/host.ts ever calls them — confirmed by
  // grepping the runtime's source: KHR_node_visibility/selectability/
  // hoverability only ever reach a host through applyPointer's pointer
  // strings above. Implemented anyway, with equivalent logic to the
  // corresponding router rows, so a caller that DOES invoke them directly
  // (bypassing the interpreter, e.g. host demo UI toggles in M2) gets
  // correct behavior rather than a silent no-op.
  setNodeVisibility(nodeIndex: number, visible: boolean): void {
    const object = this.tables.nodeByIndex[nodeIndex];
    if (object) {
      object.visible = visible;
    }
  }

  setNodeSelectable(nodeIndex: number, selectable: boolean): void {
    this.tables.setSelectable(nodeIndex, selectable);
  }

  setNodeHoverable(nodeIndex: number, hoverable: boolean): void {
    this.tables.setHoverable(nodeIndex, hoverable);
  }
}
