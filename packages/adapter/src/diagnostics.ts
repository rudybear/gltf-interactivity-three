// Recorder for pointer writes the router (pointer-router.ts) doesn't know
// how to apply to a three.js scene. The interpreter itself is silent about
// this — `SceneAdapter.applyPointer` is a fire-and-forget void call, so if
// we don't record misses ourselves nobody ever finds out a family is
// unhandled. Every unknown pointer is "family-normalized" (numeric path
// segments collapsed to `*`) before being counted, so e.g.
// `/nodes/3/translation` and `/nodes/7/translation` land in one bucket
// instead of exploding into one entry per node/material index — this is
// exactly the shape INTEGRATION-NOTES.md's friction log wants (a short list
// of *families*, not a firehose of individual pointer strings).
export type UnknownPointerEntry = {
  family: string;
  count: number;
  example: string;
  exampleValue: unknown;
};

export class DiagnosticsRecorder {
  private readonly unknown = new Map<string, UnknownPointerEntry>();
  private readonly notes: string[] = [];

  // Collapses numeric path segments to "*" so pointers that only differ by
  // glTF collection index (node/material/texture index, array index, etc.)
  // aggregate into a single family bucket.
  static normalizeFamily(pointer: string): string {
    return pointer
      .split("/")
      .map((segment) => (segment.length > 0 && /^\d+$/.test(segment) ? "*" : segment))
      .join("/");
  }

  recordUnknownPointer(pointer: string, value: unknown): void {
    const family = DiagnosticsRecorder.normalizeFamily(pointer);
    const existing = this.unknown.get(family);
    if (existing) {
      existing.count += 1;
      return;
    }
    this.unknown.set(family, { family, count: 1, example: pointer, exampleValue: value });
  }

  // Free-text notes for anything diagnostics-worthy that isn't a pointer
  // miss (e.g. "material clone array was empty for material 4" from
  // tables.ts). Kept alongside unknownPointers in the same snapshot so a
  // host's demo overlay (M2) has one place to read from.
  recordNote(note: string): void {
    this.notes.push(note);
  }

  snapshot(): { unknownPointers: UnknownPointerEntry[]; notes: string[] } {
    return {
      unknownPointers: [...this.unknown.values()].sort((a, b) => b.count - a.count),
      notes: [...this.notes]
    };
  }

  reset(): void {
    this.unknown.clear();
    this.notes.length = 0;
  }
}
