# gltf-interactivity-three

A three.js host adapter for [`@gltfi/runtime`](https://github.com/rudybear/gltf-interactivity)'s
`KHR_interactivity` interpreter — the battle-test question this repo answers
is: *is the `@gltfi` interpreter easy to embed in a real third-party engine?*
No three.js `KHR_interactivity` implementation exists yet (Khronos'
ratification announcement cites Babylon, UX3D, Magic Leap, and Google — no
three.js), so this also fills a real ecosystem gap.

## Status: M1 (adapter core)

- **M0 Bootstrap** — done: pnpm workspace, vendored `@gltfi/{kernel,runtime,gltf}`
  tarballs, `scripts/fetch-assets.mjs`, CI skeleton.
- **M1 Adapter core** — done: `packages/adapter` (`@gltfi/three-adapter`) —
  GLB parsing, index tables, pointer router (must-have families), scene
  adapter, host, picking, diagnostics, testing helpers, GLTFLoader plugin
  registration. Loader-free vitest suite + a headless (no three.js, no
  renderer) node smoke test against a real showcase asset.
- **M2 Demo app**, **M3 Conformance gate**, **M4 Polish + report** — not
  started.

See [`INTEGRATION-NOTES.md`](./INTEGRATION-NOTES.md) for the running friction
report (what's awkward about embedding `@gltfi/runtime`, what this repo
worked around, and what should change upstream).

## Dev quickstart

Requires the sibling monorepo checked out at `../gltf-interactivity` (used
only by `refresh:vendor`; the vendored tarballs under `vendor/` are checked
into this repo, so a normal `pnpm install` does not need it).

```bash
pnpm install
pnpm fetch:assets    # clones the KHR_interactivity showcase/conformance corpus into external/
pnpm build           # tsc -b the adapter package
pnpm test            # vitest — loader-free, hand-built IndexTables over real three.js objects
pnpm smoke           # headless node smoke test: GLB -> interpreter -> recording adapter, no three.js
```

To refresh the vendored `@gltfi/*` tarballs from the sibling monorepo after
it changes:

```bash
pnpm refresh:vendor
pnpm install
```

## Repo layout

```
packages/adapter/        @gltfi/three-adapter — src/{index,plugin,tables,pointer-router,adapter,host,picking,glb,diagnostics,testing}.ts
vendor/                   vendored @gltfi/{kernel,runtime,gltf} tarballs (checked in)
scripts/                  fetch-assets.mjs, refresh-vendor.mjs, smoke-host.mjs
external/                 gitignored KHR_interactivity corpus (fetch-assets.mjs target)
.github/workflows/ci.yml  install -> fetch:assets -> build -> test -> smoke
```

## License

MIT — see [`LICENSE`](./LICENSE).
