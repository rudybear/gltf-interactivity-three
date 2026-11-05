// ThreeInteractivityHost: the glue an app actually instantiates. Owns one
// InteractivityRuntime (packages/runtime/src/host.ts — the interpreter's own
// hover/select/dirty-tracking wrapper) bound to one ThreeSceneAdapter, and
// exposes the small surface an app's render loop needs: start/tick/
// consumeDirty/select/hover/queueEvent/diagnostics/dispose.
//
// Two BIN (binary chunk) sources are supported, preferring the one a
// GLTFLoader-based caller already paid for:
//   1. `parser.extensions["KHR_binary_glTF"].body` — set by GLTFLoader
//      itself whenever it parsed a real .glb (see three@0.185.0's
//      GLTFBinaryExtension in examples/jsm/loaders/GLTFLoader.js; the key
//      name is a historical leftover from glTF 1.0's binary extension, but
//      it's what modern GLTFLoader still uses internally to stash the BIN
//      chunk on the parser instance).
//   2. Failing that, `glbBuffer` run through this package's own glb.ts
//      walker — for callers that only have the raw ArrayBuffer + JSON (no
//      GLTFLoader parser at all), e.g. scripts/smoke-host.mjs.
import { InteractivityRuntime, resolveGraph, type InteractivityEvent } from "@gltfi/runtime";
// ActiveCameraProjection is not re-exported by the runtime; derive it.
type CameraProjection = NonNullable<Parameters<InteractivityRuntime["setActiveCamera"]>[2]>;
import * as THREE from "three";
import { ThreeSceneAdapter } from "./adapter.js";
import { DiagnosticsRecorder } from "./diagnostics.js";
import { parseGlb } from "./glb.js";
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
  // Fallback BIN source when there's no `parser` (or its GLB body is
  // absent, e.g. a .gltf + .bin pair) — run through glb.ts. Only consulted
  // when a raw GLB ArrayBuffer is actually available; a .gltf+.bin pair
  // should instead pass the already-fetched BIN bytes... which this option
  // does NOT cover (no such asset exists in this repo's must-have corpus;
  // documented as a known gap, not a must-have family).
  glbBuffer?: ArrayBuffer | Uint8Array;
  // When provided, tick() feeds camera.position/quaternion into the
  // runtime's activeCamera pointers BEFORE advancing time each frame (see
  // this file's tick() doc comment — the reference viewer never wires this
  // up at all; F5 in INTEGRATION-NOTES.md).
  camera?: THREE.Camera;
  // Load-time spec validation (default true). With validation on, the
  // constructor throws InteractivityValidationError (see `err.diagnostics`)
  // for an invalid graph/extension. Pass false to skip it.
  validate?: boolean;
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
  return buildIndexTables(options.parser, options.scene);
}

export class ThreeInteractivityHost {
  // Genuinely private now — testing.ts's engineLikeFromHost no longer
  // reaches through this field (see asEngineLike() below and
  // INTEGRATION-NOTES.md's F2, fixed upstream in gltf-interactivity@7280003).
  private readonly runtime: InteractivityRuntime;
  private readonly tables: IndexTables;
  private readonly diagnosticsRecorder = new DiagnosticsRecorder();
  private readonly camera?: THREE.Camera;

  constructor(options: ThreeInteractivityHostOptions) {
    const bin = resolveBinary(options);
    // resolveGraph honors KHR_interactivity.graph (default graph selection)
    // and, unless validate === false, throws InteractivityValidationError.
    const validate = options.validate;
    const graph =
      validate === false
        ? (options.gltf?.extensions?.KHR_interactivity?.graphs?.[options.gltf.extensions.KHR_interactivity.graph ?? 0] as any)
        : resolveGraph(options.gltf);
    if (!graph) {
      throw new Error("ThreeInteractivityHost: glTF has no usable KHR_interactivity graph.");
    }
    this.tables = resolveTables(options);
    this.camera = options.camera;
    this.runtime = new InteractivityRuntime(graph, options.gltf, bin, validate === undefined ? undefined : { validate });
    this.runtime.bindAdapter(new ThreeSceneAdapter(this.tables, this.diagnosticsRecorder));
  }

  start(): void {
    this.runtime.start();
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
    if (this.camera) {
      this.runtime.setActiveCamera(
        this.camera.position.toArray() as [number, number, number],
        this.camera.quaternion.toArray() as [number, number, number, number],
        cameraProjection(this.camera)
      );
    }
    this.runtime.tick(dtSeconds);
  }

  consumeDirty(): boolean {
    return this.runtime.consumeDirty();
  }

  select(nodeIndex: number, point: [number, number, number] = [NaN, NaN, NaN], rayOrigin?: [number, number, number]): void {
    this.runtime.setSelection(nodeIndex, point, rayOrigin);
  }

  // Runtime owns hover in/out + ancestor-chain bubbling entirely (see
  // packages/runtime/src/host.ts's InteractivityRuntime.setHover) — a host
  // never computes transitions itself, it just reports the current pick.
  // Callers (picking.ts) pass -1 on a raycast miss.
  hover(nodeIndex: number, point: [number, number, number] = [NaN, NaN, NaN]): void {
    this.runtime.setHover(nodeIndex, point);
  }

  queueEvent(event: InteractivityEvent): void {
    this.runtime.queueEvent(event);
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
    return this.runtime.asEngineLike();
  }

  // No GPU/GL/native resources of our own to release (three.js objects
  // outlive us; disposing THEM is the app's job) — this exists so an app's
  // engine on/off toggle (M2) has one obvious call to make, and so future
  // teardown needs (event listeners, RAF handles, etc.) have a home.
  dispose(): void {
    this.diagnosticsRecorder.reset();
  }
}
