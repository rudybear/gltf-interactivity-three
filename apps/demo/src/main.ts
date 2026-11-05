// Entry point: routes between the two demo modes based on URL params (see
// the plan's "Demo app" section).
//   ?conformance=1  -> renderer-less window.__conformance page (src/conformance.ts)
//   (default)       -> gallery mode: 17-model dropdown, WebGPURenderer, picking,
//                      diagnostics overlay (src/gallery.ts)
// Both are dynamic imports so conformance mode (used by scripts/demo-smoke.mjs
// and the eventual M3 node runner) never pulls in OrbitControls/renderer code
// it doesn't need, and vice versa.
import "./style.css";

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) {
  throw new Error("Missing #app root element.");
}

const params = new URLSearchParams(location.search);

if (params.get("conformance") === "1") {
  void import("./conformance.js").then(({ initConformanceMode }) => initConformanceMode(root));
} else {
  void import("./gallery.js").then(({ initGalleryMode }) => initGalleryMode(root)).catch((error) => {
    console.error("[gltfi-demo] gallery mode failed to start:", error);
    root.textContent = `Failed to start: ${error instanceof Error ? error.message : String(error)}`;
  });
}
