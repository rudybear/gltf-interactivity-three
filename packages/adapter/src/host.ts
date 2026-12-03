// ThreeInteractivityHost: the glue an app actually instantiates. Owns one
// InteractivityRuntime (packages/runtime/src/host.ts — the interpreter's own
// hover/select/dirty-tracking wrapper) bound to one ThreeSceneAdapter, and
// exposes the small surface an app's render loop needs: start/tick/
// consumeDirty/select/hover/queueEvent/diagnostics/dispose.
//
// Buffer bytes (animation/start, KHR_animation_pointer sampling, accessors) are
// supplied to the runtime for EVERY glTF buffer source, in this order:
//   `options.buffers` (explicit) > buffers the loader plugin preloaded through
//   the GLTFParser (GLB body, data: URIs, external .bin) > the GLB BIN plus
//   `data:` URIs (resolveEmbeddedBuffers). A .gltf + external .bin asset
//   without a plugin: `buffers: await loadGltfBuffers(gltf, { loadExternal })`.
// The runtime's own `bin` argument (GLB BIN) is still passed, from:
//   1. `parser.extensions["KHR_binary_glTF"].body` — set by GLTFLoader
//      itself whenever it parsed a real .glb (see three@0.185.0's
//      GLTFBinaryExtension in examples/jsm/loaders/GLTFLoader.js; the key
//      name is a historical leftover from glTF 1.0's binary extension, but
//      it's what modern GLTFLoader still uses internally to stash the BIN
//      chunk on the parser instance).
//   2. Failing that, `glbBuffer` run through this package's own glb.ts
//      walker — for callers that only have the raw ArrayBuffer + JSON (no
//      GLTFLoader parser at all), e.g. scripts/smoke-host.mjs.
import { EventBus, InteractivityRuntime, resolveEmbeddedBuffers, resolveGraph, type InteractivityEvent } from "@gltfi/runtime";
import { getGltf21Info, semanticJsonOf } from "./gltf21.js";
import type { ExternalAssetInstance } from "./external-assets.js";
// ActiveCameraProjection is not re-exported by the runtime; derive it.
type CameraProjection = NonNullable<Parameters<InteractivityRuntime["setActiveCamera"]>[2]>;
import * as THREE from "three";
import { ThreeSceneAdapter } from "./adapter.js";
import { DiagnosticsRecorder } from "./diagnostics.js";
import { parseGlb } from "./glb.js";
import { getPreloadedBuffers } from "./buffers.js";
import { buildIndexTables, IndexTables, type GLTFParserLike } from "./tables.js";

export type ThreeInteractivityHostParser = GLTFParserLike & {
  extensions?: Record<string, { body?: ArrayBuffer | Uint8Array | null } | undefined>;
};

export type ThreeInteractivityHostOptions = {
  // The raw glTF JSON (parser.json when a GLTFLoader parsed it) — this is
  // what resolveGraph() consumes to build the KHR_interactivity Graph.
  gltf: any;
  // A GLTFLoader parser instance, when one exists: supplies both the BIN
  // chunk (extensions["KHR_binary_glTF"].body) and, together with `scene`,
  // the IndexTables (via buildIndexTables). Omit for a loader-free host —
  // pass `tables` directly instead (see testing.ts / scripts/smoke-host.mjs).
  parser?: ThreeInteractivityHostParser;
  scene?: THREE.Object3D;
  // Pre-built IndexTables — escape hatch for callers that already have one
  // (e.g. plugin.ts's onTables hook cached it) or that have none at all and
  // just want the interpreter wired up without a scene graph (smoke tests).
  tables?: IndexTables;
  // Fallback GLB BIN source when there's no `parser` (or its GLB body is
  // absent) — run through glb.ts. For .gltf assets with external .bin files
  // use `buffers` (see loadGltfBuffers).
  glbBuffer?: ArrayBuffer | Uint8Array;
  // Explicit bytes of every glTF buffer, index-aligned with gltf.buffers
  // (null = unavailable). Overrides the default resolution: buffers the
  // loader plugin preloaded for `parser`, else the GLB BIN + `data:` URIs.
  // Use loadGltfBuffers() to produce this for loader-free hosts with
  // external .bin files.
  buffers?: Array<Uint8Array | ArrayBuffer | null | undefined>;
  // When provided, tick() feeds camera.position/quaternion into the
  // runtime's activeCamera pointers BEFORE advancing time each frame (see
  // this file's tick() doc comment — the reference viewer never wires this
  // up at all; F5 in INTEGRATION-NOTES.md).
  camera?: THREE.Camera;
  // Load-time spec validation (default true). With validation on, the
  // constructor throws InteractivityValidationError (see `err.diagnostics`)
  // for an invalid graph/extension. Pass false to skip it.
  validate?: boolean;
  // glTF 2.1 external assets: nested asset instances to run as their own
  // engine instances on a shared EventBus. Default: the instances the loader
  // plugin recorded for `parser`/`gltf` (info.externalAssets). Pass [] to
  // disable nested engines.
  externalAssets?: ExternalAssetInstance[];
  // Shared bus (nested hosts receive the parent's). Created on demand when
  // there are nested instances.
  eventBus?: EventBus;
  // Name used when joining the EventBus (diagnostics only).
  name?: string;
};

function cameraProjection(camera: THREE.Camera): CameraProjection | null {
  const c = camera as any;
  if (c.isPerspectiveCamera) {
    return {
      type: "perspective",
      aspectRatio: c.aspect,
      yfov: THREE.MathUtils.degToRad(c.fov),
      znear: c.near,
      zfar: c.far
    };
  }
  if (c.isOrthographicCamera) {
    return {
      type: "orthographic",
      xmag: (c.right - c.left) / 2 / (c.zoom || 1),
      ymag: (c.top - c.bottom) / 2 / (c.zoom || 1),
      znear: c.near,
      zfar: c.far
    };
  }
  return null;
}

function resolveBinary(options: ThreeInteractivityHostOptions): Uint8Array | undefined {
  // glTF 2.1: the BIN that matches the semantic JSON's merged buffer layout
  // (a GLBv3 input was converted; the caller's raw glbBuffer would not parse).
  const prepared = getGltf21Info(options.parser)?.prepared ?? getGltf21Info(options.gltf)?.prepared;
  if (prepared?.bin) {
    return prepared.bin;
  }
  const body = options.parser?.extensions?.["KHR_binary_glTF"]?.body;
  if (body) {
    return body instanceof Uint8Array ? body : new Uint8Array(body);
  }
  if (options.glbBuffer) {
    return parseGlb(options.glbBuffer).bin ?? undefined;
  }
  return undefined;
}

function resolveTables(options: ThreeInteractivityHostOptions): IndexTables {
  if (options.tables) {
    return options.tables;
  }
  if (!options.parser || !options.scene) {
    throw new Error(
      "ThreeInteractivityHost: provide either `tables` directly, or both `parser` and `scene` to build one."
    );
  }
  // Prefer the tables the loader plugin already built (shared state: node
  // visibility, bounding-volume helpers, ...); else build from the parser.
  const known = getGltf21Info(options.parser)?.tables;
  if (known) {
    return known;
  }
  return buildIndexTables(options.parser, options.scene, options.gltf);
}

export class ThreeInteractivityHost {
  // Genuinely private now — testing.ts's engineLikeFromHost no longer
  // reaches through this field (see asEngineLike() below and
  // INTEGRATION-NOTES.md's F2, fixed upstream in gltf-interactivity@7280003).
  // Undefined only for a glTF 2.1 root asset that has no graph of its own
  // but hosts nested external assets that do.
  private readonly runtime?: InteractivityRuntime;
  private readonly tables: IndexTables;
  private readonly diagnosticsRecorder = new DiagnosticsRecorder();
  private readonly camera?: THREE.Camera;
  readonly bus?: EventBus;
  private readonly leaveBus: Array<() => void> = [];
  // One host per nested external-asset instance that carries a graph.
  readonly nested: ThreeInteractivityHost[] = [];
  readonly instance?: ExternalAssetInstance;

  constructor(options: ThreeInteractivityHostOptions & { instance?: ExternalAssetInstance }) {
    // glTF 2.1: the loader hands three a down-leveled JSON; the interpreter
    // must see the ORIGINAL 2.1 semantics (core visible, emissiveStrength,
    // buffer layout of the merged GLB, ...).
    const info = getGltf21Info(options.parser) ?? getGltf21Info(options.gltf);
    const gltf = semanticJsonOf(options.gltf);
    const instances = options.externalAssets ?? info?.externalAssets ?? [];
    const nestedWithGraph = flattenInstances(instances);
    this.instance = options.instance;

    const bin = resolveBinary(options);
    const prepared21 = info?.prepared;
    const buffers: Array<Uint8Array | ArrayBuffer | null | undefined> =
      options.buffers ??
      (prepared21?.bin ? undefined : getPreloadedBuffers(options.parser)) ??
      resolveEmbeddedBuffers(gltf, bin);
    // resolveGraph honors KHR_interactivity.graph (default graph selection)
    // and, unless validate === false, throws InteractivityValidationError.
    const validate = options.validate;
    const hasGraph = Boolean(gltf?.extensions?.KHR_interactivity);
    const graph = !hasGraph
      ? undefined
      : validate === false
        ? (gltf?.extensions?.KHR_interactivity?.graphs?.[gltf.extensions.KHR_interactivity.graph ?? 0] as any)
        : resolveGraph(gltf);
    if (!graph && nestedWithGraph.length === 0) {
      throw new Error("ThreeInteractivityHost: glTF has no usable KHR_interactivity graph.");
    }
    this.tables = resolveTables({ ...options, gltf });
    this.camera = options.camera;
    if (graph) {
      this.runtime = new InteractivityRuntime(graph, gltf, bin, validate === undefined ? { buffers } : { validate, buffers });
      this.runtime.bindAdapter(new ThreeSceneAdapter(this.tables, this.diagnosticsRecorder));
    }

    // Nested engines: one per instantiated copy (first level only; each
    // nested host recurses into its own instances), all on one bus. This host
    // joins first, so bus delivery order is parent, then nested depth-first.
    this.bus = options.eventBus ?? (instances.length > 0 ? new EventBus() : undefined);
    if (this.bus && this.runtime) {
      this.leaveBus.push(this.runtime.joinEventBus(this.bus, options.name ?? "root"));
    }
    for (const inst of instances) {
      this.addNested(inst, options, validate);
    }
  }

  private addNested(inst: ExternalAssetInstance, options: ThreeInteractivityHostOptions, validate: boolean | undefined): void {
    const nestedJson = inst.info?.json ?? inst.gltf?.parser?.json;
    const hasOwnGraph = Boolean(nestedJson?.extensions?.KHR_interactivity);
    if (!hasOwnGraph && flattenInstances(inst.children).length === 0) {
      return;
    }
    const host = new ThreeInteractivityHost({
      gltf: inst.gltf.parser.json,
      parser: inst.gltf.parser,
      scene: inst.gltf.scene,
      tables: inst.tables,
      camera: options.camera,
      validate,
      eventBus: this.bus,
      externalAssets: inst.children,
      name: `${options.name ?? "root"}/node${inst.nodeIndex}:${inst.key}`,
      instance: inst
    });
    this.nested.push(host);
  }

  // Pick owners (tables + host) of every nested instance, for Picker's 4th
  // constructor argument: `new Picker(tables, host, strategy, () => host.nestedPickOwners())`.
  nestedPickOwners(): Array<{ tables: IndexTables; host: ThreeInteractivityHost }> {
    return this.allHosts().slice(1).map((h) => ({ tables: h.getTables(), host: h }));
  }

  // The engine instances this host drives: itself plus every nested one,
  // depth-first.
  allHosts(): ThreeInteractivityHost[] {
    return [this, ...this.nested.flatMap((n) => n.allHosts())];
  }

  start(): void {
    this.runtime?.start();
    for (const n of this.nested) n.start();
  }

  // Feeds the render loop's camera into the runtime's activeCameraPosition/
  // activeCameraRotation pointers BEFORE advancing time, so any onTick flow
  // that reads them this frame sees the current camera (setActiveCamera
  // itself just stores the two arrays — see packages/runtime/src/host.ts —
  // it does not trigger anything on its own). This is genuinely optional:
  // the KHR_interactivity reference viewer never calls setActiveCamera at
  // all, leaving those pointers permanently NaN (F5 in INTEGRATION-NOTES.md)
  // — we wire it because leaving it unwired would make every activeCamera-
  // reading graph node silently useless for anyone embedding via this
  // adapter, for no benefit.
  tick(dtSeconds: number): void {
    if (this.camera && this.runtime) {
      this.runtime.setActiveCamera(
        this.camera.position.toArray() as [number, number, number],
        this.camera.quaternion.toArray() as [number, number, number, number],
        cameraProjection(this.camera)
      );
    }
    this.runtime?.tick(dtSeconds);
    for (const n of this.nested) n.tick(dtSeconds);
  }

  consumeDirty(): boolean {
    let dirty = this.runtime?.consumeDirty() ?? false;
    for (const n of this.nested) {
      dirty = n.consumeDirty() || dirty;
    }
    return dirty;
  }

  select(nodeIndex: number, point: [number, number, number] = [NaN, NaN, NaN], rayOrigin?: [number, number, number]): void {
    this.runtime?.setSelection(nodeIndex, point, rayOrigin);
  }

  // Runtime owns hover in/out + ancestor-chain bubbling entirely (see
  // packages/runtime/src/host.ts's InteractivityRuntime.setHover) — a host
  // never computes transitions itself, it just reports the current pick.
  // Callers (picking.ts) pass -1 on a raycast miss.
  hover(nodeIndex: number, point: [number, number, number] = [NaN, NaN, NaN]): void {
    this.runtime?.setHover(nodeIndex, point);
  }

  queueEvent(event: InteractivityEvent): void {
    this.runtime?.queueEvent(event);
    for (const n of this.nested) n.queueEvent(event);
  }

  diagnostics() {
    return this.diagnosticsRecorder.snapshot();
  }

  getTables(): IndexTables {
    return this.tables;
  }

  // Public seam for testing.ts's engineLikeFromHost (F2, see
  // INTEGRATION-NOTES.md): fixed upstream in gltf-interactivity@7280003 by
  // adding InteractivityRuntime.asEngineLike() (packages/runtime/src/host.ts)
  // — a conformance-judge-ready EngineInteractive view of the runtime that
  // no longer requires reaching through this class's own private `runtime`
  // field (let alone THAT instance's own private RuntimeGraph field, the
  // second hop testing.ts used to need). Delegates straight through.
  asEngineLike() {
    if (!this.runtime) {
      throw new Error("ThreeInteractivityHost: this asset has no graph of its own (only nested external assets do).");
    }
    return this.runtime.asEngineLike();
  }

  // No GPU/GL/native resources of our own to release (three.js objects
  // outlive us; disposing THEM is the app's job) — this exists so an app's
  // engine on/off toggle (M2) has one obvious call to make, and so future
  // teardown needs (event listeners, RAF handles, etc.) have a home.
  dispose(): void {
    for (const n of this.nested) n.dispose();
    for (const leave of this.leaveBus.splice(0)) leave();
    this.diagnosticsRecorder.reset();
  }
}

// Instances (recursively) that carry a KHR_interactivity graph.
function flattenInstances(instances: ExternalAssetInstance[]): ExternalAssetInstance[] {
  const out: ExternalAssetInstance[] = [];
  for (const inst of instances) {
    const json = inst.info?.json ?? inst.gltf?.parser?.json;
    if (json?.extensions?.KHR_interactivity) out.push(inst);
    out.push(...flattenInstances(inst.children));
  }
  return out;
}
