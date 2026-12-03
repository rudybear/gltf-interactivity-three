// Routing coverage for the KHR_materials_* / KHR_texture_transform pointer
// templates added after M4 (iridescence, volume, anisotropy, dispersion,
// clearcoat normal scale, and texture transforms on every remaining slot),
// plus the "unsupported -> recorded as unknown pointer" contract.
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { DiagnosticsRecorder } from "../src/diagnostics.js";
import { applyPointer } from "../src/pointer-router.js";
import { IndexTables } from "../src/tables.js";

function setup(material: THREE.Material) {
  const tables = new IndexTables();
  tables.setMaterials(0, [material]);
  return { tables, diagnostics: new DiagnosticsRecorder() };
}

describe("ext materials: scalar/color factors", () => {
  const scalars: Array<[string, string, number]> = [
    ["/materials/0/extensions/KHR_materials_iridescence/iridescenceFactor", "iridescence", 0.7],
    ["/materials/0/extensions/KHR_materials_iridescence/iridescenceIor", "iridescenceIOR", 1.6],
    ["/materials/0/extensions/KHR_materials_volume/attenuationDistance", "attenuationDistance", 2.5],
    ["/materials/0/extensions/KHR_materials_volume/thicknessFactor", "thickness", 0.4],
    ["/materials/0/extensions/KHR_materials_anisotropy/anisotropyStrength", "anisotropy", 0.8],
    ["/materials/0/extensions/KHR_materials_anisotropy/anisotropyRotation", "anisotropyRotation", 1.2],
    ["/materials/0/extensions/KHR_materials_dispersion/dispersion", "dispersion", 0.3]
  ];
  for (const [pointer, prop, v] of scalars) {
    it(`${pointer} -> ${prop}`, () => {
      const mat = new THREE.MeshPhysicalMaterial();
      const { tables, diagnostics } = setup(mat);
      applyPointer(tables, pointer, v, diagnostics);
      expect((mat as unknown as Record<string, number>)[prop]).toBeCloseTo(v, 6);
      expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
    });
  }

  it("iridescenceThicknessMinimum/Maximum write the two ends of iridescenceThicknessRange", () => {
    const mat = new THREE.MeshPhysicalMaterial();
    const { tables, diagnostics } = setup(mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_iridescence/iridescenceThicknessMinimum", 150, diagnostics);
    expect(mat.iridescenceThicknessRange).toEqual([150, 400]);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_iridescence/iridescenceThicknessMaximum", 900, diagnostics);
    expect(mat.iridescenceThicknessRange).toEqual([150, 900]);
  });

  it("attenuationColor writes linear RGB", () => {
    const mat = new THREE.MeshPhysicalMaterial();
    const { tables, diagnostics } = setup(mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_volume/attenuationColor", [0.1, 0.5, 0.9], diagnostics);
    expect(mat.attenuationColor.r).toBeCloseTo(0.1, 5);
    expect(mat.attenuationColor.g).toBeCloseTo(0.5, 5);
    expect(mat.attenuationColor.b).toBeCloseTo(0.9, 5);
  });

  it("clearcoatNormalTexture/scale writes both components of clearcoatNormalScale", () => {
    const mat = new THREE.MeshPhysicalMaterial();
    const { tables, diagnostics } = setup(mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_clearcoat/clearcoatNormalTexture/scale", 0.35, diagnostics);
    expect(mat.clearcoatNormalScale.x).toBeCloseTo(0.35, 6);
    expect(mat.clearcoatNormalScale.y).toBeCloseTo(0.35, 6);
  });
});

describe("ext materials: KHR_texture_transform on every slot", () => {
  const slots: Array<[string, string]> = [
    ["pbrMetallicRoughness/baseColorTexture", "map"],
    ["pbrMetallicRoughness/metallicRoughnessTexture", "metalnessMap"],
    ["normalTexture", "normalMap"],
    ["occlusionTexture", "aoMap"],
    ["emissiveTexture", "emissiveMap"],
    ["extensions/KHR_materials_clearcoat/clearcoatTexture", "clearcoatMap"],
    ["extensions/KHR_materials_clearcoat/clearcoatRoughnessTexture", "clearcoatRoughnessMap"],
    ["extensions/KHR_materials_clearcoat/clearcoatNormalTexture", "clearcoatNormalMap"],
    ["extensions/KHR_materials_sheen/sheenColorTexture", "sheenColorMap"],
    ["extensions/KHR_materials_sheen/sheenRoughnessTexture", "sheenRoughnessMap"],
    ["extensions/KHR_materials_specular/specularTexture", "specularIntensityMap"],
    ["extensions/KHR_materials_specular/specularColorTexture", "specularColorMap"],
    ["extensions/KHR_materials_transmission/transmissionTexture", "transmissionMap"],
    ["extensions/KHR_materials_volume/thicknessTexture", "thicknessMap"],
    ["extensions/KHR_materials_iridescence/iridescenceTexture", "iridescenceMap"],
    ["extensions/KHR_materials_iridescence/iridescenceThicknessTexture", "iridescenceThicknessMap"],
    ["extensions/KHR_materials_anisotropy/anisotropyTexture", "anisotropyMap"]
  ];
  for (const [prefix, slot] of slots) {
    it(`${prefix} offset/scale/rotation -> ${slot} texture`, () => {
      const mat = new THREE.MeshPhysicalMaterial();
      const tex = new THREE.Texture();
      (mat as unknown as Record<string, THREE.Texture>)[slot] = tex;
      const { tables, diagnostics } = setup(mat);
      const base = `/materials/0/${prefix}/extensions/KHR_texture_transform`;
      applyPointer(tables, `${base}/offset`, [0.25, 0.5], diagnostics);
      applyPointer(tables, `${base}/scale`, [2, 3], diagnostics);
      applyPointer(tables, `${base}/rotation`, 0.75, diagnostics);
      const out = (mat as unknown as Record<string, THREE.Texture>)[slot];
      expect(out.offset.toArray()).toEqual([0.25, 0.5]);
      expect(out.repeat.toArray()).toEqual([2, 3]);
      expect(out.rotation).toBeCloseTo(0.75, 6);
      expect(tex.repeat.toArray()).toEqual([1, 1]); // original shared texture untouched
      expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
    });
  }
});

describe("unsupported pointers", () => {
  it("templates three.js cannot represent are recorded as unknown pointers (not applied)", () => {
    const { tables, diagnostics } = setup(new THREE.MeshPhysicalMaterial());
    applyPointer(tables, "/cameras/0/perspective/yfov", 0.9, diagnostics);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_volume/bogus", 1, diagnostics);
    const families = diagnostics.snapshot().unknownPointers.map((e) => e.family);
    expect(families).toContain("/cameras/*/perspective/yfov");
    expect(families).toContain("/materials/*/extensions/KHR_materials_volume/bogus");
  });

  it("a property missing on the material (MeshStandardMaterial) is noted, not thrown", () => {
    const mat = new THREE.MeshStandardMaterial();
    const { tables, diagnostics } = setup(mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_iridescence/iridescenceFactor", 0.5, diagnostics);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_iridescence/iridescenceThicknessMinimum", 5, diagnostics);
    expect(diagnostics.snapshot().notes.length).toBe(2);
  });
});
