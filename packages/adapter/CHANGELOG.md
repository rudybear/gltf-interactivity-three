# Changelog

## 0.1.0

First npm release.

- Depends on `@gltfi/runtime` `^0.2.1` from npm (the runtime inlines the kernel); the `@gltfi/kernel` dependency is gone. Vendored tarballs removed.
- `ThreeInteractivityHost`: new `validate` option (default true). Load-time spec validation throws `InteractivityValidationError` from the constructor; inspect `err.diagnostics`. `validate: false` skips validation and picks `KHR_interactivity.graph` (default 0) directly.
- `ThreeInteractivityHost` with a `camera` now also feeds the camera projection (perspective or orthographic) to `setActiveCamera` each tick.
- `registerInteractivity(loader, { validate: true })` validates the KHR_interactivity extension in `afterRoot`, so the GLTFLoader load rejects with `InteractivityValidationError`.
- `EngineLike` / `SentEvent` are now re-exported from `@gltfi/runtime` (`SentEvent.payload` is `[boolean, number, number, number, ...unknown[]]`).
- Packaging: `files`, `publishConfig.access: public`, `prepack` rebuilds `dist` (no source maps, no tests).
