# @gltfi/three-adapter

three.js host adapter for the [`@gltfi/runtime`](https://www.npmjs.com/package/@gltfi/runtime) `KHR_interactivity` interpreter. It maps the runtime's pointer reads/writes onto a three.js scene (nodes, materials, lights, cameras, animation-free state), and provides picking (hover/select) and a `GLTFLoader` plugin.

## Install

```bash
npm i @gltfi/three-adapter three
```

`three` (>= 0.180.0) is a peer dependency; `@gltfi/runtime` is installed for you.

## Usage

```ts
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { registerInteractivity, ThreeInteractivityHost } from "@gltfi/three-adapter";

const loader = new GLTFLoader();
let parser: any;
registerInteractivity(loader);
loader.register((p) => { parser = p; return { name: "capture-parser" }; });

const gltf = await loader.loadAsync("model.glb");
scene.add(gltf.scene);

const host = new ThreeInteractivityHost({
  gltf: parser.json,
  parser,
  scene: gltf.scene,
  camera // optional: fed (position, rotation, projection) to the runtime every tick
});
host.start();

renderer.setAnimationLoop(() => {
  host.tick(clock.getDelta());
  renderer.render(scene, camera);
});
```

Use `Picker` / `RaycasterPickStrategy` to forward pointer hover/select to `host.hover()` / `host.select()`.

## Buffer sources (animation / accessor data)

`animation/start` and `KHR_animation_pointer` sampling need the bytes of every glTF buffer, not only the GLB BIN chunk. `ThreeInteractivityHost` resolves them in this order: `options.buffers` (explicit, index-aligned with `gltf.buffers`) > the buffers `registerInteractivity()` preloaded through the `GLTFParser` (GLB body, `data:` URIs and external `.bin` files, resolved with the loader's path/manager; best effort, a failing buffer becomes `null`) > the GLB BIN plus `data:` URIs. Loader-free hosts with external `.bin` files use the helper:

```ts
import { loadGltfBuffers, ThreeInteractivityHost } from "@gltfi/three-adapter";
const buffers = await loadGltfBuffers(gltfJson, {
  glbBuffer,                                   // optional: raw .glb bytes
  loadExternal: (uri) => fetch(new URL(uri, base)).then((r) => r.arrayBuffer())
});
const host = new ThreeInteractivityHost({ gltf: gltfJson, tables, buffers });
```

## glTF 2.1 (draft)

`registerInteractivity(loader)` also makes the stock `GLTFLoader` read glTF 2.1 assets (GLBv3 containers, core `node.visible` and `material.emissiveStrength`, WebP/quantized attributes without their 2.0 extension, `files` / `externalAssets` composition). The interpreter still sees the original 2.1 JSON, so `/nodes/{}/visible`, `/materials/{}/emissiveStrength`, bounding-volume and shape pointers work. Use `prepareGltf21()` directly to feed a loader you do not control. Nested external assets with a `KHR_interactivity` graph run as their own engine instances (`host.nested`) on a shared `EventBus`. See the repo's INTEGRATION-NOTES.md for the design decisions.

## Validation errors

`@gltfi/runtime` 0.2.x validates the extension at load time. An invalid graph makes the `ThreeInteractivityHost` constructor throw `InteractivityValidationError`:

```ts
import { isInteractivityValidationError } from "@gltfi/runtime";

try {
  new ThreeInteractivityHost({ gltf: json, parser, scene });
} catch (err) {
  if (isInteractivityValidationError(err)) {
    for (const d of err.diagnostics) console.warn(d.code, d.message, d.path);
  } else throw err;
}
```

Pass `validate: false` to skip validation. To fail at load time instead, use `registerInteractivity(loader, { validate: true })`; the `GLTFLoader` promise then rejects with the same error. `KHR_interactivity.graph` selects the default graph.

## License

MIT
