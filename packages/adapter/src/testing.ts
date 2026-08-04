// engineLikeFromHost(host, gltfJson): adapts a ThreeInteractivityHost to the
// EngineLike shape the KHR_interactivity conformance judge protocol drives
// (packages/conformance/src/protocol.ts's judgeTest, and this repo's own
// eventual tests/conformance/ runner — M3). Mirrors
// packages/conformance/src/interp-adapter.ts's interpEngineFromRuntime
// field-for-field (see that file — READ IT — for the authoritative mapping
// this ports), with one extra wrinkle noted below.
//
// interp-adapter.ts wraps a bare RuntimeGraph (the interpreter's own
// internal state object), so `runtime.eventPayloads` is a single, direct
// property access. This file wraps a ThreeInteractivityHost, which wraps an
// InteractivityRuntime instance (packages/runtime/src/host.ts's own
// hover/select/dirty-tracking class — itself deliberately narrow-surfaced,
// exposing only getVariable/variableCount/time publicly), which in turn
// privately wraps the RuntimeGraph. So this file's reach costs TWO `as any`
// hops instead of interp-adapter.ts's one: first to ThreeInteractivityHost's
// own private `runtime` field (an InteractivityRuntime instance — F2 in
// INTEGRATION-NOTES.md), then to THAT instance's own private `runtime`
// field (the RuntimeGraph). Both hops are logged there as a compounding
// finding beyond F1-F8: layering a host wrapper on top of InteractivityRuntime
// doubles this particular friction rather than just inheriting it once.
import type { ThreeInteractivityHost } from "./host.js";

export type SentEvent = {
  eventIndex: number;
  externalId?: string;
  payload: [boolean, number, number, number];
};

export type EngineLike = {
  start(): void;
  advance(dt: number): void;
  getVariableByIndex(index: number): unknown;
  readonly variableCount: number;
  readonly time: number;
  readonly sentEvents: readonly SentEvent[];
  readonly eventDefaults: readonly (number | undefined)[];
};

// `gltfJson` is the same raw glTF JSON passed as `gltf` to
// ThreeInteractivityHost's constructor — eventDefaults reads each declared
// event's default `expectedDuration` straight from
// extensions.KHR_interactivity.graphs[N].events, exactly like
// packages/conformance/src/interp-adapter.ts reads it from the resolved
// Graph's own `.events` (same source data, resolveGraph just copies it
// through — see packages/runtime/src/interpreter.ts's resolveGraph).
export function engineLikeFromHost(host: ThreeInteractivityHost, gltfJson: any): EngineLike {
  const interactivityRuntime = (host as any).runtime; // InteractivityRuntime instance — F2, hop 1
  const runtimeGraph = (interactivityRuntime as any).runtime; // RuntimeGraph — F2, hop 2

  const extension = gltfJson?.extensions?.KHR_interactivity;
  const graphIndex = extension?.graph ?? 0;
  const events: any[] = extension?.graphs?.[graphIndex]?.events ?? [];

  return {
    start() {
      host.start();
    },
    advance(dt: number) {
      host.tick(dt);
    },
    getVariableByIndex(index: number) {
      return interactivityRuntime.getVariable(index);
    },
    get variableCount(): number {
      return interactivityRuntime.variableCount;
    },
    get time(): number {
      return interactivityRuntime.time;
    },
    get sentEvents(): SentEvent[] {
      const out: SentEvent[] = [];
      const eventPayloads: Map<number, any> = runtimeGraph.eventPayloads;
      for (const [eventIndex, payload] of eventPayloads) {
        out.push({
          eventIndex,
          externalId: events[eventIndex]?.id,
          payload: [
            Boolean(payload.boolParameter),
            Number(payload.intParameter ?? 0),
            Number(payload.floatParameter ?? 0),
            Number(payload.expectedDuration ?? 0)
          ]
        });
      }
      return out;
    },
    get eventDefaults(): (number | undefined)[] {
      return events.map((event) => {
        const raw = event?.values?.expectedDuration?.value?.[0];
        return raw !== undefined ? Number(raw) : undefined;
      });
    }
  };
}
