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
