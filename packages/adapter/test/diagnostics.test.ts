import { describe, expect, it } from "vitest";
import { DiagnosticsRecorder } from "../src/diagnostics.js";

describe("DiagnosticsRecorder.normalizeFamily", () => {
  it("collapses numeric path segments to * so different indices land in one family bucket", () => {
    expect(DiagnosticsRecorder.normalizeFamily("/nodes/3/translation")).toBe("/nodes/*/translation");
    expect(DiagnosticsRecorder.normalizeFamily("/materials/12/pbrMetallicRoughness/metallicFactor")).toBe(
      "/materials/*/pbrMetallicRoughness/metallicFactor"
    );
  });

  it("leaves non-numeric segments (extension names, property names) untouched", () => {
    expect(DiagnosticsRecorder.normalizeFamily("/nodes/0/extensions/KHR_node_visibility/visible")).toBe(
      "/nodes/*/extensions/KHR_node_visibility/visible"
    );
  });
});

describe("DiagnosticsRecorder", () => {
  it("counts repeated pointers in the same family and remembers one example", () => {
    const diagnostics = new DiagnosticsRecorder();
    diagnostics.recordUnknownPointer("/nodes/1/mesh", 2);
    diagnostics.recordUnknownPointer("/nodes/7/mesh", 9);
    diagnostics.recordUnknownPointer("/nodes/1/mesh", 3);

    const [entry] = diagnostics.snapshot().unknownPointers;
    expect(entry.family).toBe("/nodes/*/mesh");
    expect(entry.count).toBe(3);
    expect(entry.example).toBe("/nodes/1/mesh");
  });

  it("reset() clears both unknown pointers and notes", () => {
    const diagnostics = new DiagnosticsRecorder();
    diagnostics.recordUnknownPointer("/nodes/1/mesh", 2);
    diagnostics.recordNote("something noteworthy");
    diagnostics.reset();
    expect(diagnostics.snapshot()).toEqual({ unknownPointers: [], notes: [] });
  });
});
