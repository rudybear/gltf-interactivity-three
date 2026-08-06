// engineLikeFromHost(host, gltfJson): adapts a ThreeInteractivityHost to the
// EngineLike shape the KHR_interactivity conformance judge protocol drives
// (packages/conformance/src/protocol.ts's judgeTest, and this repo's own
// tests/conformance/ runner — M3).
//
// F2 (see INTEGRATION-NOTES.md) used to make this a two-`as any`-hop reach:
// first through ThreeInteractivityHost's own private `runtime` field (an
// InteractivityRuntime instance), then through THAT instance's own private
// `runtime` field (the RuntimeGraph), just to get at `eventPayloads`/
// `graph.events` for sentEvents/eventDefaults — because neither was part of
// InteractivityRuntime's public API.
//
// Fixed upstream in gltf-interactivity@7280003: InteractivityRuntime gained
// a public asEngineLike() (packages/runtime/src/host.ts) returning a
// conformance-judge-ready EngineInteractive view, with sentEvents/
// eventDefaults derived internally off the runtime's own graph — no
// private-field reach needed anymore. ThreeInteractivityHost.asEngineLike()
// (host.ts) delegates straight to it, and this function just forwards to
// that — zero `as any` casts left.
//
// `gltfJson` is kept as a parameter purely for call-site compatibility
// (apps/demo/src/conformance.ts, packages/adapter/test/testing.test.ts both
// still pass it) — it is no longer read here. asEngineLike()'s sentEvents/
// eventDefaults already come from the same source data (resolveGraph
// (options.gltf) in host.ts's constructor built the resolved Graph from
// this exact JSON; asEngineLike() reads events off that resolved Graph
// instead of re-parsing the raw JSON a second time here).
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

export function engineLikeFromHost(host: ThreeInteractivityHost, gltfJson?: unknown): EngineLike {
  void gltfJson; // kept for call-site compatibility only — see header comment
  return host.asEngineLike();
}
