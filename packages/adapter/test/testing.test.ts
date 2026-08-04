// engineLikeFromHost's job is entirely about the (host as any).runtime.runtime
// reach (see testing.ts's header comment / INTEGRATION-NOTES.md's F2), so
// this test fakes a ThreeInteractivityHost-shaped object with exactly that
// private-field layout rather than building a real InteractivityRuntime —
// the mapping logic being verified (sentEvents/eventDefaults field shapes)
// doesn't depend on the interpreter actually running.
import { describe, expect, it } from "vitest";
import { engineLikeFromHost } from "../src/testing.js";
import type { ThreeInteractivityHost } from "../src/host.js";

function fakeHost(options: {
  variables?: unknown[];
  time?: number;
  eventPayloads?: Map<number, Record<string, unknown>>;
  events?: Array<Record<string, unknown>>;
}) {
  const variables = options.variables ?? [];
  let started = false;
  let advanced = 0;
  const host = {
    runtime: {
      getVariable(index: number) {
        return variables[index];
      },
      variableCount: variables.length,
      time: options.time ?? 0,
      runtime: {
        eventPayloads: options.eventPayloads ?? new Map()
      }
    },
    start() {
      started = true;
    },
    tick(dt: number) {
      advanced += dt;
    }
  };
  return { host: host as unknown as ThreeInteractivityHost, wasStarted: () => started, totalAdvanced: () => advanced };
}

describe("engineLikeFromHost", () => {
  it("delegates start()/advance() to the host's own start()/tick()", () => {
    const { host, wasStarted, totalAdvanced } = fakeHost({});
    const engine = engineLikeFromHost(host, {});
    engine.start();
    engine.advance(0.5);
    expect(wasStarted()).toBe(true);
    expect(totalAdvanced()).toBe(0.5);
  });

  it("reads variables/time straight through the InteractivityRuntime instance's own public API", () => {
    const { host } = fakeHost({ variables: [{ type: "float", data: [1] }, { type: "int", data: [2] }], time: 3.5 });
    const engine = engineLikeFromHost(host, {});
    expect(engine.variableCount).toBe(2);
    expect(engine.time).toBe(3.5);
    expect(engine.getVariableByIndex(1)).toEqual({ type: "int", data: [2] });
  });

  it("maps eventPayloads (reached through the double as-any hop) to SentEvent[], matching interp-adapter.ts's field shape", () => {
    const gltfJson = {
      extensions: {
        KHR_interactivity: {
          graphs: [{ events: [{ id: "onDone" }, { id: "onFail" }] }]
        }
      }
    };
    const { host } = fakeHost({
      eventPayloads: new Map([[1, { boolParameter: true, intParameter: 7, floatParameter: 1.25, expectedDuration: 2 }]])
    });
    const engine = engineLikeFromHost(host, gltfJson);
    expect(engine.sentEvents).toEqual([{ eventIndex: 1, externalId: "onFail", payload: [true, 7, 1.25, 2] }]);
  });

  it("reads eventDefaults from the raw gltf JSON's declared events, not from sentEvents", () => {
    const gltfJson = {
      extensions: {
        KHR_interactivity: {
          graphs: [
            {
              events: [
                { id: "a", values: { expectedDuration: { value: [1.5] } } },
                { id: "b" } // no default declared
              ]
            }
          ]
        }
      }
    };
    const { host } = fakeHost({});
    const engine = engineLikeFromHost(host, gltfJson);
    expect(engine.eventDefaults).toEqual([1.5, undefined]);
  });
});
