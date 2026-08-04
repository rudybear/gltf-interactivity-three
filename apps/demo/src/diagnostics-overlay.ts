// The gallery mode diagnostics panel: model name, unhandled-pointer families
// (live from ThreeInteractivityHost.diagnostics(), see
// packages/adapter/src/diagnostics.ts), a rolling-average host.tick() cost,
// and the currently hovered/selected glTF node name. Deliberately DOM-only
// (no framework) — this is a demo, not a design system.
import type { UnknownPointerEntry } from "@gltfi/three-adapter";

export type OverlayState = {
  modelLabel: string;
  backendLabel: string;
  engineEnabled: boolean;
  tickMsAvg: number | null;
  unhandledPointers: readonly UnknownPointerEntry[];
  hoveredNodeName: string | null;
  selectedNodeName: string | null;
};

export type DiagnosticsOverlay = {
  element: HTMLElement;
  update(state: OverlayState): void;
};

export function createDiagnosticsOverlay(): DiagnosticsOverlay {
  const element = document.createElement("aside");
  element.className = "diagnostics-overlay";

  function update(state: OverlayState): void {
    const pointerRows =
      state.unhandledPointers.length === 0
        ? `<div class="diagnostics-row muted">none</div>`
        : state.unhandledPointers
            .slice(0, 8)
            .map(
              (entry) =>
                `<div class="diagnostics-row"><code>${escapeHtml(entry.family)}</code><span>&times;${entry.count}</span></div>`
            )
            .join("");

    element.innerHTML = `
      <h2>${escapeHtml(state.modelLabel)}</h2>
      <div class="diagnostics-line"><span>Renderer</span><strong>${escapeHtml(state.backendLabel)}</strong></div>
      <div class="diagnostics-line"><span>Engine</span><strong>${state.engineEnabled ? "on" : "off"}</strong></div>
      <div class="diagnostics-line"><span>tick() avg</span><strong>${
        state.tickMsAvg === null ? "—" : `${state.tickMsAvg.toFixed(3)} ms`
      }</strong></div>
      <div class="diagnostics-line"><span>Hovered</span><strong>${escapeHtml(state.hoveredNodeName ?? "—")}</strong></div>
      <div class="diagnostics-line"><span>Selected</span><strong>${escapeHtml(state.selectedNodeName ?? "—")}</strong></div>
      <h3>Unhandled pointer families</h3>
      <div class="diagnostics-pointer-list">${pointerRows}</div>
    `;
  }

  update({
    modelLabel: "",
    backendLabel: "",
    engineEnabled: true,
    tickMsAvg: null,
    unhandledPointers: [],
    hoveredNodeName: null,
    selectedNodeName: null
  });

  return { element, update };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

// Tiny fixed-window rolling average for tick() cost, in milliseconds.
export function createRollingAverage(windowSize = 60) {
  const samples: number[] = [];
  return {
    push(value: number): number {
      samples.push(value);
      if (samples.length > windowSize) {
        samples.shift();
      }
      return samples.reduce((sum, v) => sum + v, 0) / samples.length;
    },
    reset(): void {
      samples.length = 0;
    }
  };
}
