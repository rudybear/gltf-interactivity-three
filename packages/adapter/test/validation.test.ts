import { describe, expect, it } from "vitest";
import { isInteractivityValidationError } from "@gltfi/runtime";
import { ThreeInteractivityHost } from "../src/host.js";
import { IndexTables } from "../src/tables.js";
import { registerInteractivity } from "../src/plugin.js";

const invalid = { extensions: { KHR_interactivity: { graphs: [] } } };

describe("validation surfacing", () => {
  it("host constructor throws InteractivityValidationError with diagnostics", () => {
    const tables = new IndexTables();
    try {
      new ThreeInteractivityHost({ gltf: invalid, tables });
      expect.unreachable();
    } catch (e) {
      expect(isInteractivityValidationError(e)).toBe(true);
      expect((e as any).diagnostics.length).toBeGreaterThan(0);
    }
  });

  it("validate:false skips validation", () => {
    const tables = new IndexTables();
    expect(() => new ThreeInteractivityHost({ gltf: invalid, tables, validate: false })).not.toThrow(/Invalid KHR_interactivity/);
  });

  it("plugin validate:true throws from afterRoot", () => {
    let plugin: any;
    registerInteractivity({ register: (cb) => { plugin ??= cb({ json: invalid, associations: new Map() }); } }, { validate: true });
    expect(() => plugin.afterRoot({ scene: {}, userData: {} })).toThrow(/Invalid KHR_interactivity/);
  });
});
