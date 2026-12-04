// M4 nice-to-have router families — same loader-free discipline as
// pointer-router.test.ts (hand-built IndexTables over real three.js
// Object3D/Material/Light instances, no GLTFLoader/GL in sight). Split into
// its own file purely for readability (pointer-router.test.ts was already
// long before M4's ~25 new rows); the M1 must-have coverage stays in
// pointer-router.test.ts unchanged.
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { DiagnosticsRecorder } from "../src/diagnostics.js";
import { applyPointer } from "../src/pointer-router.js";
import { IndexTables } from "../src/tables.js";

function materialTables(index: number, material: THREE.Material): { tables: IndexTables; diagnostics: DiagnosticsRecorder } {
  const tables = new IndexTables();
  tables.setMaterials(index, [material]);
  return { tables, diagnostics: new DiagnosticsRecorder() };
}

describe("pointer-router M4: full PBR factors", () => {
  it("/materials/N/pbrMetallicRoughness/metallicFactor writes Material.metalness", () => {
    const mat = new THREE.MeshStandardMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/pbrMetallicRoughness/metallicFactor", 0.75, diagnostics);
    expect(mat.metalness).toBeCloseTo(0.75, 6);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });

  it("/materials/N/pbrMetallicRoughness/roughnessFactor writes Material.roughness", () => {
    const mat = new THREE.MeshStandardMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/pbrMetallicRoughness/roughnessFactor", 0.25, diagnostics);
    expect(mat.roughness).toBeCloseTo(0.25, 6);
  });

  it("/materials/N/emissiveFactor writes Material.emissive in linear space, fanned out across clones", () => {
    const matA = new THREE.MeshStandardMaterial();
    const matB = new THREE.MeshStandardMaterial();
    const tables = new IndexTables();
    tables.setMaterials(0, [matA, matB]);
    const diagnostics = new DiagnosticsRecorder();
    applyPointer(tables, "/materials/0/emissiveFactor", [0.1, 0.2, 0.3], diagnostics);
    for (const mat of [matA, matB]) {
      expect(mat.emissive.r).toBeCloseTo(0.1, 5);
      expect(mat.emissive.g).toBeCloseTo(0.2, 5);
      expect(mat.emissive.b).toBeCloseTo(0.3, 5);
    }
  });

  it("/materials/N/normalTexture/scale sets normalScale.x AND .y to the same glTF scalar", () => {
    const mat = new THREE.MeshStandardMaterial({ normalScale: new THREE.Vector2(1, 1) });
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/normalTexture/scale", 0.5, diagnostics);
    expect(mat.normalScale.x).toBeCloseTo(0.5, 6);
    expect(mat.normalScale.y).toBeCloseTo(0.5, 6);
  });

  it("/materials/N/occlusionTexture/strength writes Material.aoMapIntensity", () => {
    const mat = new THREE.MeshStandardMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/occlusionTexture/strength", 0.6, diagnostics);
    expect(mat.aoMapIntensity).toBeCloseTo(0.6, 6);
  });

  it("/materials/N/alphaCutoff writes Material.alphaTest", () => {
    const mat = new THREE.MeshStandardMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/alphaCutoff", 0.42, diagnostics);
    expect(mat.alphaTest).toBeCloseTo(0.42, 6);
  });

  it("records a diagnostic note (not a crash) when the material index has no tracked materials", () => {
    const tables = new IndexTables();
    const diagnostics = new DiagnosticsRecorder();
    applyPointer(tables, "/materials/4/pbrMetallicRoughness/roughnessFactor", 0.5, diagnostics);
    expect(diagnostics.snapshot().notes.some((n) => n.includes("no materials for material index 4"))).toBe(true);
  });
});

describe("pointer-router M4: KHR_materials_* factors on MeshPhysicalMaterial", () => {
  it("KHR_materials_emissive_strength/emissiveStrength writes Material.emissiveIntensity (base Material property, no MeshPhysicalMaterial needed)", () => {
    const mat = new THREE.MeshStandardMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_emissive_strength/emissiveStrength", 3.5, diagnostics);
    expect(mat.emissiveIntensity).toBeCloseTo(3.5, 6);
  });

  it("KHR_materials_clearcoat/clearcoatFactor and clearcoatRoughnessFactor write MeshPhysicalMaterial.clearcoat/.clearcoatRoughness", () => {
    const mat = new THREE.MeshPhysicalMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_clearcoat/clearcoatFactor", 0.8, diagnostics);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_clearcoat/clearcoatRoughnessFactor", 0.15, diagnostics);
    expect(mat.clearcoat).toBeCloseTo(0.8, 6);
    expect(mat.clearcoatRoughness).toBeCloseTo(0.15, 6);
  });

  it("KHR_materials_sheen/sheenColorFactor and sheenRoughnessFactor write MeshPhysicalMaterial.sheenColor (linear)/.sheenRoughness", () => {
    const mat = new THREE.MeshPhysicalMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_sheen/sheenColorFactor", [0.9, 0.1, 0.4], diagnostics);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_sheen/sheenRoughnessFactor", 0.3, diagnostics);
    expect(mat.sheenColor.r).toBeCloseTo(0.9, 5);
    expect(mat.sheenColor.g).toBeCloseTo(0.1, 5);
    expect(mat.sheenColor.b).toBeCloseTo(0.4, 5);
    expect(mat.sheenRoughness).toBeCloseTo(0.3, 6);
  });

  it("KHR_materials_transmission/transmissionFactor writes MeshPhysicalMaterial.transmission", () => {
    const mat = new THREE.MeshPhysicalMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_transmission/transmissionFactor", 0.9, diagnostics);
    expect(mat.transmission).toBeCloseTo(0.9, 6);
  });

  it("KHR_materials_ior/ior writes MeshPhysicalMaterial.ior", () => {
    const mat = new THREE.MeshPhysicalMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_ior/ior", 1.8, diagnostics);
    expect(mat.ior).toBeCloseTo(1.8, 6);
  });

  it("KHR_materials_specular/specularFactor writes specularINTENSITY (not 'specular'), specularColorFactor writes specularColor (linear)", () => {
    const mat = new THREE.MeshPhysicalMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_specular/specularFactor", 0.7, diagnostics);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_specular/specularColorFactor", [0.2, 0.5, 0.8], diagnostics);
    expect(mat.specularIntensity).toBeCloseTo(0.7, 6);
    expect(mat.specularColor.r).toBeCloseTo(0.2, 5);
    expect(mat.specularColor.g).toBeCloseTo(0.5, 5);
    expect(mat.specularColor.b).toBeCloseTo(0.8, 5);
  });

  it("records a diagnostic note (not a crash) when the fanned-out material lacks the physical property (plain MeshStandardMaterial, not upgraded)", () => {
    const mat = new THREE.MeshStandardMaterial(); // no clearcoat/sheen/etc.
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_clearcoat/clearcoatFactor", 0.5, diagnostics);
    expect(diagnostics.snapshot().notes.some((n) => n.includes("material lacks 'clearcoat'"))).toBe(true);
    // Still not counted as an unknown pointer — the FAMILY is known/routed,
    // this material instance just doesn't support it.
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });

  it("iridescence/anisotropy/volume/dispersion are routed onto MeshPhysicalMaterial (see pointer-router-ext-materials.test.ts)", () => {
    const mat = new THREE.MeshPhysicalMaterial();
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_iridescence/iridescenceFactor", 0.5, diagnostics);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_anisotropy/anisotropyStrength", 0.5, diagnostics);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
    expect(mat.iridescence).toBe(0.5);
    expect(mat.anisotropy).toBe(0.5);
  });
});

describe("pointer-router M4: remaining KHR_texture_transform slots", () => {
  it("metallicRoughnessTexture clone-on-write repoints BOTH metalnessMap and roughnessMap to the SAME clone", () => {
    const shared = new THREE.Texture();
    const mat = new THREE.MeshStandardMaterial({ metalnessMap: shared, roughnessMap: shared });
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(
      tables,
      "/materials/0/pbrMetallicRoughness/metallicRoughnessTexture/extensions/KHR_texture_transform/offset",
      [0.3, 0.4],
      diagnostics
    );
    expect(mat.metalnessMap).toBe(mat.roughnessMap); // still the same instance as each other
    expect(mat.metalnessMap).not.toBe(shared); // but not the original
    expect(shared.offset.toArray()).toEqual([0, 0]); // original untouched
    expect(mat.metalnessMap!.offset.toArray()).toEqual([0.3, 0.4]);

    // A second write (scale) reuses the SAME clone rather than re-cloning.
    applyPointer(
      tables,
      "/materials/0/pbrMetallicRoughness/metallicRoughnessTexture/extensions/KHR_texture_transform/scale",
      [2, 2],
      diagnostics
    );
    expect(mat.roughnessMap!.repeat.toArray()).toEqual([2, 2]);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });

  it("normalTexture/occlusionTexture/emissiveTexture transform slots clone-on-write independently of each other and of baseColorTexture", () => {
    const normalTex = new THREE.Texture();
    const aoTex = new THREE.Texture();
    const emissiveTex = new THREE.Texture();
    const mat = new THREE.MeshStandardMaterial({ normalMap: normalTex, aoMap: aoTex, emissiveMap: emissiveTex });
    const { tables, diagnostics } = materialTables(0, mat);

    applyPointer(tables, "/materials/0/normalTexture/extensions/KHR_texture_transform/offset", [0.1, 0], diagnostics);
    applyPointer(tables, "/materials/0/occlusionTexture/extensions/KHR_texture_transform/offset", [0.2, 0], diagnostics);
    applyPointer(tables, "/materials/0/emissiveTexture/extensions/KHR_texture_transform/offset", [0.3, 0], diagnostics);

    expect(mat.normalMap).not.toBe(normalTex);
    expect(mat.aoMap).not.toBe(aoTex);
    expect(mat.emissiveMap).not.toBe(emissiveTex);
    expect(mat.normalMap!.offset.x).toBeCloseTo(0.1, 6);
    expect(mat.aoMap!.offset.x).toBeCloseTo(0.2, 6);
    expect(mat.emissiveMap!.offset.x).toBeCloseTo(0.3, 6);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });

  it("KHR_materials_clearcoat's 3 texture-transform slots (clearcoatTexture/clearcoatRoughnessTexture/clearcoatNormalTexture) route independently", () => {
    const mat = new THREE.MeshPhysicalMaterial({
      clearcoatMap: new THREE.Texture(),
      clearcoatRoughnessMap: new THREE.Texture(),
      clearcoatNormalMap: new THREE.Texture()
    });
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_clearcoat/clearcoatTexture/extensions/KHR_texture_transform/scale", [2, 2], diagnostics);
    applyPointer(
      tables,
      "/materials/0/extensions/KHR_materials_clearcoat/clearcoatRoughnessTexture/extensions/KHR_texture_transform/scale",
      [3, 3],
      diagnostics
    );
    applyPointer(
      tables,
      "/materials/0/extensions/KHR_materials_clearcoat/clearcoatNormalTexture/extensions/KHR_texture_transform/rotation",
      Math.PI,
      diagnostics
    );
    expect(mat.clearcoatMap!.repeat.toArray()).toEqual([2, 2]);
    expect(mat.clearcoatRoughnessMap!.repeat.toArray()).toEqual([3, 3]);
    expect(mat.clearcoatNormalMap!.rotation).toBeCloseTo(Math.PI, 6);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });

  it("KHR_materials_sheen's 2 texture-transform slots (sheenColorTexture/sheenRoughnessTexture) route independently", () => {
    const mat = new THREE.MeshPhysicalMaterial({
      sheenColorMap: new THREE.Texture(),
      sheenRoughnessMap: new THREE.Texture()
    });
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/extensions/KHR_materials_sheen/sheenColorTexture/extensions/KHR_texture_transform/offset", [0.5, 0.5], diagnostics);
    applyPointer(
      tables,
      "/materials/0/extensions/KHR_materials_sheen/sheenRoughnessTexture/extensions/KHR_texture_transform/offset",
      [0.25, 0.25],
      diagnostics
    );
    expect(mat.sheenColorMap!.offset.toArray()).toEqual([0.5, 0.5]);
    expect(mat.sheenRoughnessMap!.offset.toArray()).toEqual([0.25, 0.25]);
  });

  it("records a diagnostic note (not a crash) when the texture info slot is absent on the fanned-out material", () => {
    const mat = new THREE.MeshStandardMaterial(); // no normalMap at all
    const { tables, diagnostics } = materialTables(0, mat);
    applyPointer(tables, "/materials/0/normalTexture/extensions/KHR_texture_transform/offset", [0.1, 0.1], diagnostics);
    expect(diagnostics.snapshot().notes.some((n) => n.includes("no normalTexture for material index 0"))).toBe(true);
  });
});

describe("pointer-router M4: KHR_lights_punctual", () => {
  function tablesWithLight(index: number, light: THREE.Light): { tables: IndexTables; diagnostics: DiagnosticsRecorder } {
    const tables = new IndexTables();
    tables.setLight(index, light);
    return { tables, diagnostics: new DiagnosticsRecorder() };
  }

  it("color writes Light.color in linear space", () => {
    const light = new THREE.PointLight(0xffffff, 1);
    const { tables, diagnostics } = tablesWithLight(0, light);
    applyPointer(tables, "/extensions/KHR_lights_punctual/lights/0/color", [1, 0, 0], diagnostics);
    expect(light.color.r).toBeCloseTo(1, 5);
    expect(light.color.g).toBeCloseTo(0, 5);
    expect(light.color.b).toBeCloseTo(0, 5);
  });

  it("intensity is a direct assignment with no unit conversion, matching GLTFLoader's own load-time behavior", () => {
    const light = new THREE.PointLight(0xffffff, 1);
    const { tables, diagnostics } = tablesWithLight(0, light);
    applyPointer(tables, "/extensions/KHR_lights_punctual/lights/0/intensity", 42, diagnostics);
    expect(light.intensity).toBe(42);
  });

  it("range writes PointLight.distance", () => {
    const light = new THREE.PointLight(0xffffff, 1, 0);
    const { tables, diagnostics } = tablesWithLight(0, light);
    applyPointer(tables, "/extensions/KHR_lights_punctual/lights/0/range", 12, diagnostics);
    expect(light.distance).toBe(12);
  });

  it("range on a DirectionalLight (no .distance) records a note instead of throwing", () => {
    const light = new THREE.DirectionalLight(0xffffff, 1);
    const { tables, diagnostics } = tablesWithLight(0, light);
    applyPointer(tables, "/extensions/KHR_lights_punctual/lights/0/range", 12, diagnostics);
    expect(diagnostics.snapshot().notes.some((n) => n.includes("no 'distance'"))).toBe(true);
  });

  it("spot/innerConeAngle and spot/outerConeAngle independently update SpotLight.angle/.penumbra without clobbering each other", () => {
    // Constructor args: (color, intensity, distance, angle, penumbra) — so
    // this light starts at outerConeAngle=PI/4, penumbra=0, which
    // IndexTables.setLight reverse-computes to a SEEDED innerConeAngle of
    // outer*(1-penumbra) = PI/4 (see tables.test.ts for direct coverage of
    // that seeding step; this test is about the write side).
    const light = new THREE.SpotLight(0xffffff, 1, 0, Math.PI / 4, 0);
    const { tables, diagnostics } = tablesWithLight(0, light);

    // Only outerConeAngle written — angle updates; penumbra recomputes from
    // the SEEDED innerConeAngle (PI/4) against the NEW outerConeAngle
    // (PI/3), not from 0/garbage: 1 - (PI/4)/(PI/3) = 0.25.
    applyPointer(tables, "/extensions/KHR_lights_punctual/lights/0/spot/outerConeAngle", Math.PI / 3, diagnostics);
    expect(light.angle).toBeCloseTo(Math.PI / 3, 6);
    expect(light.penumbra).toBeCloseTo(0.25, 6);

    // Now innerConeAngle written — angle stays at outerConeAngle (PI/3, not
    // reset), penumbra recomputed again: 1 - (PI/6)/(PI/3) = 0.5.
    applyPointer(tables, "/extensions/KHR_lights_punctual/lights/0/spot/innerConeAngle", Math.PI / 6, diagnostics);
    expect(light.angle).toBeCloseTo(Math.PI / 3, 6);
    expect(light.penumbra).toBeCloseTo(0.5, 6);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });

  it("spot cone angles on a non-spot light record a note instead of throwing", () => {
    const light = new THREE.PointLight(0xffffff, 1);
    const { tables, diagnostics } = tablesWithLight(0, light);
    applyPointer(tables, "/extensions/KHR_lights_punctual/lights/0/spot/innerConeAngle", 0.2, diagnostics);
    expect(diagnostics.snapshot().notes.some((n) => n.includes("not a spot light"))).toBe(true);
  });

  it("records a diagnostic note (not a crash) for an untracked light index", () => {
    const tables = new IndexTables();
    const diagnostics = new DiagnosticsRecorder();
    applyPointer(tables, "/extensions/KHR_lights_punctual/lights/7/intensity", 5, diagnostics);
    expect(diagnostics.snapshot().notes.some((n) => n.includes("no Light for light index 7"))).toBe(true);
  });
});

describe("pointer-router: glTF cameras", () => {
  const setup = (...cams: THREE.Camera[]) => {
    const tables = new IndexTables();
    tables.camerasByIndex[0] = cams;
    return { tables, diagnostics: new DiagnosticsRecorder() };
  };
  const persp = () => new THREE.PerspectiveCamera(40, 1.5, 0.1, 100);
  const ortho = () => new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);

  it("perspective yfov (radians) -> fov (degrees), aspectRatio -> aspect, near/far, projection matrix updated", () => {
    const cam = persp();
    const { tables, diagnostics } = setup(cam);
    const before = cam.projectionMatrix.clone();
    applyPointer(tables, "/cameras/0/perspective/yfov", Math.PI / 2, diagnostics);
    expect(cam.fov).toBeCloseTo(90, 9);
    expect(cam.projectionMatrix.equals(before)).toBe(false);
    applyPointer(tables, "/cameras/0/perspective/aspectRatio", 2, diagnostics);
    expect(cam.aspect).toBe(2);
    applyPointer(tables, "/cameras/0/perspective/znear", 0.5, diagnostics);
    applyPointer(tables, "/cameras/0/perspective/zfar", 50, diagnostics);
    expect([cam.near, cam.far]).toEqual([0.5, 50]);
    expect(cam.projectionMatrix.elements[0]).toBeCloseTo(1 / (Math.tan(Math.PI / 4) * 2), 9);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });

  it("an infinite perspective zfar becomes a finite far plane", () => {
    const cam = persp();
    const { tables, diagnostics } = setup(cam);
    applyPointer(tables, "/cameras/0/perspective/zfar", Infinity, diagnostics);
    expect(Number.isFinite(cam.far)).toBe(true);
    expect(cam.far).toBeGreaterThan(1e5);
  });

  it("orthographic xmag/ymag set symmetric left/right and top/bottom; znear/zfar set near/far", () => {
    const cam = ortho();
    const { tables, diagnostics } = setup(cam);
    applyPointer(tables, "/cameras/0/orthographic/xmag", 3, diagnostics);
    applyPointer(tables, "/cameras/0/orthographic/ymag", 2, diagnostics);
    applyPointer(tables, "/cameras/0/orthographic/znear", 0.2, diagnostics);
    applyPointer(tables, "/cameras/0/orthographic/zfar", 20, diagnostics);
    expect([cam.left, cam.right, cam.top, cam.bottom]).toEqual([-3, 3, 2, -2]);
    expect([cam.near, cam.far]).toEqual([0.2, 20]);
    expect(cam.projectionMatrix.elements[0]).toBeCloseTo(1 / 3, 9);
    expect(cam.projectionMatrix.elements[5]).toBeCloseTo(1 / 2, 9);
    expect(diagnostics.snapshot().unknownPointers).toHaveLength(0);
  });

  it("fans out across every node's clone of the camera", () => {
    const a = persp();
    const b = persp();
    const { tables, diagnostics } = setup(a, b);
    applyPointer(tables, "/cameras/0/perspective/yfov", 1, diagnostics);
    expect(a.fov).toBeCloseTo(b.fov, 9);
    expect(a.fov).toBeCloseTo(57.29577951308232, 6);
  });

  it("a missing camera or a type mismatch records a note and does not throw", () => {
    const { tables, diagnostics } = setup(persp());
    applyPointer(tables, "/cameras/3/perspective/yfov", 1, diagnostics);
    applyPointer(tables, "/cameras/0/orthographic/xmag", 1, diagnostics);
    const snap = diagnostics.snapshot();
    expect(snap.unknownPointers).toHaveLength(0);
    expect(snap.notes.length).toBe(2);
  });
});
