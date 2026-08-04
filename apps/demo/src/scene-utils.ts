// Small scene-graph housekeeping helpers shared by gallery mode's
// load/reload path (src/gallery.ts) — kept out of that file so its own
// load/tick/pick orchestration reads top to bottom without GPU-resource
// bookkeeping mixed in.
import * as THREE from "three";

// Frees GPU-side resources (geometries, materials, and every texture slot a
// material might reference) for everything under `root`, recursively.
// Necessary because the gallery's model dropdown reloads into the SAME
// renderer/scene repeatedly (see gallery.ts's loadModel) — three.js does not
// garbage-collect GPU buffers/textures just because a JS object is no
// longer reachable; each one needs an explicit .dispose() call or it leaks
// on every model switch.
export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if ((mesh as unknown as { isMesh?: boolean }).isMesh) {
      mesh.geometry?.dispose();
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) {
        disposeMaterial(material);
      }
    }
  });
}

function disposeMaterial(material: THREE.Material | undefined): void {
  if (!material) {
    return;
  }
  const withTextures = material as unknown as Record<string, unknown>;
  for (const key of Object.keys(withTextures)) {
    const value = withTextures[key];
    if (value instanceof THREE.Texture) {
      value.dispose();
    }
  }
  material.dispose();
}

export type FrameResult = {
  center: THREE.Vector3;
  radius: number;
};

// Auto-frames `camera` (and, if given, an OrbitControls-shaped target) on
// `root`'s world-space bounding sphere. Requires `root.updateMatrixWorld(true)`
// to have already run (or been implied by a recent render) so the Box3 walk
// sees correct world transforms — called right after a model is added to the
// scene, before the first render.
export function frameCameraOnObject(
  camera: THREE.PerspectiveCamera,
  controlsTarget: THREE.Vector3 | undefined,
  root: THREE.Object3D
): FrameResult {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const radius = Math.max(size.length() * 0.5, 0.05);

  const distance = radius * 2.6;
  camera.position.set(center.x + distance * 0.55, center.y + distance * 0.45, center.z + distance * 0.75);
  camera.near = Math.max(distance / 500, 0.01);
  camera.far = distance * 20;
  camera.lookAt(center);
  camera.updateProjectionMatrix();

  controlsTarget?.copy(center);

  return { center, radius };
}
