# Changelog

## 0.2.3

glTF camera pointers (found by gltf-cts): `/cameras/{}/perspective/{yfov,aspectRatio,znear,zfar}` and `/cameras/{}/orthographic/{xmag,ymag,znear,zfar}` writes now reach the THREE cameras `GLTFLoader` created (`IndexTables.camerasByIndex`, one entry per node using the glTF camera, found through `node.camera`) and call `updateProjectionMatrix()`. They used to be recorded as unknown pointers. yfov radians -> `fov` degrees, aspectRatio -> `aspect`, xmag/ymag -> `left/right = -/+xmag`, `bottom/top = -/+ymag`; an infinite perspective `zfar` becomes GLTFLoader's default far plane (2e6). Reads come from the interpreter (glTF JSON), unchanged; the viewport-aspect fallback of an unauthored `aspectRatio` stays the host's job. Peer range unchanged (three 0.187.0).

## 0.2.2

KHR_texture_transform pointer writes (offset / rotation / scale, every texture slot) now rebuild `texture.matrix` in glTF order (T * R * S) and set `matrixAutoUpdate = false`, matching three.js r186+ `GLTFLoader`, which stops auto-updating the matrix for rotated transforms. Previously the writes had no visible effect on such textures, and three's own T * S * R order was wrong for rotation combined with non-uniform scale. Developed against three 0.187.0; peer range unchanged.

## 0.2.1

Requires `@gltfi/runtime` `^0.3.1` (spec deviations found by gltf-cts, see its changelog): flows to unknown input sockets and unsupported operations no longer activate nodes, `*.length` of an absent array is a valid 0, matrix-only nodes expose their translation (rotation / scale are undefined), pointer template parameter ids are JSON-pointer escaped and `variable/set` assigns several variables simultaneously. No adapter code changes.

## 0.2.0

glTF 2.1 (draft, spec pin 895b1e2) support. Requires `@gltfi/runtime` `^0.3.0`.

- `prepareGltf21(input, { baseUrl })` / `parseGltf21(loader, input)`: front door for three's `GLTFLoader`. GLBv3 (merged into a GLBv2, or buffer URIs for >= 4 GiB), `minVersion >= 2.1` `visible` / `emissiveStrength` / WebP / quantization are down-leveled to glTF 2.0 + extensions with every array index preserved; invalid 2.1 input (`validateGltf21` errors, unknown chunk encodings) rejects with `Gltf21Error`.
- `registerInteractivity(loader)` now installs that front door automatically (patches `loader.parse`; plain 2.0 input passes through untouched). New options: `gltf21`, `validateGltf21`, `externalAssets`.
- The interpreter and pointer router see the ORIGINAL 2.1 JSON: `ThreeInteractivityHost` resolves it from the loaded parser (`getGltf21Info`, `semanticJsonOf`), and uses the BIN matching the merged GLBv3 layout.
- Pointer router: `/nodes/{}/visible` (effective visibility = core && KHR_node_visibility; initial values of both are applied at load), `/materials/{}/emissiveStrength`, `/nodes/{}/boundingVolume/{translation,rotation,scale}`, `/shapes/{}/<type>/<param>`.
- `visible` animation channels play through a stock `AnimationMixer` (tracks are appended to `result.animations`).
- Bounding volumes / shapes on `Object3D.userData.boundingVolume` and `IndexTables.shapes`; optional wireframe `createBoundingVolumeHelpers(tables)`.
- External assets (`files`, `externalAssets`, `node.externalAsset`): nested assets are loaded per instance (aliases, data URLs, bufferView-embedded, cycle detection), attached under the referencing node, and nested `KHR_interactivity` graphs run as their own `ThreeInteractivityHost` (`host.nested`) on a shared `EventBus` (`host.bus`). `Picker` takes a 4th argument for nested pick owners (`host.nestedPickOwners()`).
- Pointer router: KHR_materials_iridescence (`iridescenceFactor`, `iridescenceIor`, `iridescenceThicknessMinimum|Maximum`), KHR_materials_volume (`attenuationColor`, `attenuationDistance`, `thicknessFactor`), KHR_materials_anisotropy (`anisotropyStrength`, `anisotropyRotation`), KHR_materials_dispersion, clearcoat normal scale, and the KHR_texture_transform pointers (offset/rotation/scale) of the specular, specularColor, transmission, thickness, iridescence, iridescenceThickness and anisotropy textures. Camera pointers (`/cameras/{}/...`) have no three.js index mapping yet and are reported as unsupported (diagnostics; the runtime's own document still answers pointer/get and pointer/set per spec).
- Animation data from every glTF buffer source: GLB BIN, `data:` URIs and external `.bin` files (preloaded through `parser.getDependency('buffer', i)` by the loader plugin). New `ThreeInteractivityHostOptions.buffers` and `loadGltfBuffers(gltf, { glbBuffer, loadExternal })` for loader-free hosts. KHR_animation_pointer channels (material/extension/node properties) now play (runtime 0.3.0).
- Breaking-ish: `buildIndexTables(parser, scene)` tolerates an undefined scene and takes an optional 3rd `semanticJson`; initial `KHR_node_visibility.visible=false` is now applied to `Object3D.visible` at load; `ThreeInteractivityHost` may be built for an asset with no graph of its own when nested assets have one.

## 0.1.0

First npm release.

- Depends on `@gltfi/runtime` `^0.2.1` from npm (the runtime inlines the kernel); the `@gltfi/kernel` dependency is gone. Vendored tarballs removed.
- `ThreeInteractivityHost`: new `validate` option (default true). Load-time spec validation throws `InteractivityValidationError` from the constructor; inspect `err.diagnostics`. `validate: false` skips validation and picks `KHR_interactivity.graph` (default 0) directly.
- `ThreeInteractivityHost` with a `camera` now also feeds the camera projection (perspective or orthographic) to `setActiveCamera` each tick.
- `registerInteractivity(loader, { validate: true })` validates the KHR_interactivity extension in `afterRoot`, so the GLTFLoader load rejects with `InteractivityValidationError`.
- `EngineLike` / `SentEvent` are now re-exported from `@gltfi/runtime` (`SentEvent.payload` is `[boolean, number, number, number, ...unknown[]]`).
- Packaging: `files`, `publishConfig.access: public`, `prepack` rebuilds `dist` (no source maps, no tests).
