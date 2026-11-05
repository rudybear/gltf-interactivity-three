// engineLikeFromHost is now a thin forward to ThreeInteractivityHost's own
// asEngineLike() (see testing.ts's header comment / INTEGRATION-NOTES.md's
// F2 — the private-field double-hop reach this file used to fake the shape
// of was fixed upstream in gltf-interactivity@7280003 by
// InteractivityRuntime.asEngineLike(), which ThreeInteractivityHost.
// asEngineLike() (host.ts) now delegates to). So this test only needs to
// fake a ThreeInteractivityHost exposing asEngineLike(), and check
// engineLikeFromHost forwards to it untouched — including ignoring the
// now-vestigial gltfJson parameter, kept only for call-site compatibility.
import { describe, expect, it } from "vitest";
import { engineLikeFromHost, type EngineLike } from "../src/testing.js";
import type { ThreeInteractivityHost } from "../src/host.js";

function fakeHost(engineLike: EngineLike): ThreeInteractivityHost {
  const host = {
    asEngineLike() {
      return engineLike;
    }
  };
  return host as unknown as ThreeInteractivityHost;
}

function fakeEngineLike(overrides: Partial<EngineLike> = {}): EngineLike {
  return {
    start() {},
    advance() {},
    getVariableByIndex() {
      return undefined as never;
    },
    variableCount: 0,
    time: 0,
    sentEvents: [],
    eventDefaults: [],
    ...overrides
  };
}

describe("engineLikeFromHost", () => {
  it("delegates start()/advance() to host.asEngineLike()'s own start()/advance()", () => {
    let started = false;
    let advanced = 0;
    const host = fakeHost(
      fakeEngineLike({
        start() {
          started = true;
        },
        advance(dt: number) {
          advanced += dt;
        }
      })
    );
    const engine = engineLikeFromHost(host, {});
    engine.start();
    engine.advance(0.5);
    expect(started).toBe(true);
    expect(advanced).toBe(0.5);
  });

  it("reads variables/time straight through host.asEngineLike()'s own public API", () => {
    const host = fakeHost(
      fakeEngineLike({
        variableCount: 2,
        time: 3.5,
        getVariableByIndex: (index: number) => (index === 1 ? { type: "int", data: [2] } : undefined)
      })
    );
    const engine = engineLikeFromHost(host, {});
    expect(engine.variableCount).toBe(2);
    expect(engine.time).toBe(3.5);
    expect(engine.getVariableByIndex(1)).toEqual({ type: "int", data: [2] });
  });

  it("forwards sentEvents/eventDefaults exactly as host.asEngineLike() computed them", () => {
    const host = fakeHost(
      fakeEngineLike({
        sentEvents: [{ eventIndex: 1, externalId: "onFail", payload: [true, 7, 1.25, 2] }],
        eventDefaults: [1.5, undefined]
      })
    );
    const engine = engineLikeFromHost(host, { extensions: { KHR_interactivity: {} } });
    expect(engine.sentEvents).toEqual([{ eventIndex: 1, externalId: "onFail", payload: [true, 7, 1.25, 2] }]);
    expect(engine.eventDefaults).toEqual([1.5, undefined]);
  });

  it("ignores the gltfJson parameter entirely — kept only for call-site compatibility", () => {
    const host = fakeHost(fakeEngineLike({ eventDefaults: [42] }));
    expect(engineLikeFromHost(host, { some: "json" }).eventDefaults).toEqual([42]);
    expect(engineLikeFromHost(host, undefined).eventDefaults).toEqual([42]);
  });
});
