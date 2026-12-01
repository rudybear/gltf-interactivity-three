// Gallery mode: dropdown of the 17 showcase Models, WebGPURenderer (auto
// WebGL2 fallback, or forced via ?webgl=1), OrbitControls, engine on/off
// toggle, and the diagnostics overlay. Per-model flow (see the plan's Demo
// app section):
//   fetch ArrayBuffer -> GLTFLoader.parse (registerInteractivity registered)
//   -> scene -> new ThreeInteractivityHost({gltf, glbBuffer, camera})
//   -> createInteractivityPicker(...) -> host.start() -> rAF loop host.tick(dt)
import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import {
  registerInteractivity,
  ThreeInteractivityHost,
  Picker,
  RaycasterPickStrategy,
  createBoundingVolumeHelpers,
  type BoundingVolumeHelpers,
  type IndexTables,
  type PickHost
} from "@gltfi/three-adapter";
import { DEFAULT_MODEL_ID, MODELS, findModel } from "./models.js";
import { disposeObject3D, frameCameraOnObject } from "./scene-utils.js";
import { createDiagnosticsOverlay, createRollingAverage } from "./diagnostics-overlay.js";

// Thin factory wrapping `new Picker(...)` — named to match the flow this
// file's header comment (and the plan) describes; Picker itself already IS
// the "interactivity picker" (packages/adapter/src/picking.ts), this just
// gives constructing one a call site that reads the same as the rest of the
// per-model pipeline below.
function createInteractivityPicker(
  tables: IndexTables,
  pickHost: PickHost,
  nestedOwners?: () => ReturnType<ThreeInteractivityHost["nestedPickOwners"]>
): Picker {
  return new Picker(tables, pickHost, new RaycasterPickStrategy(), nestedOwners);
}

export async function initGalleryMode(root: HTMLElement): Promise<void> {
  const urlParams = new URLSearchParams(location.search);
  const forceWebGL = urlParams.get("webgl") === "1";
  const initialModelId = urlParams.get("model") && findModel(urlParams.get("model")!) ? urlParams.get("model")! : DEFAULT_MODEL_ID;

  root.innerHTML = `
    <div class="gallery-shell">
      <header class="toolbar">
        <label class="toolbar-field">
          Model
          <select id="modelSelect"></select>
        </label>
        <label class="toolbar-field toolbar-checkbox">
          <input type="checkbox" id="engineToggle" checked />
          Interactivity engine
        </label>
        <label class="toolbar-field toolbar-checkbox" id="bvField" hidden>
          <input type="checkbox" id="bvToggle" />
          Bounding volumes
        </label>
        <span id="statusLine" class="muted"></span>
      </header>
      <div class="canvas-wrap">
        <canvas id="viewerCanvas"></canvas>
      </div>
    </div>
  `;

  const canvas = root.querySelector<HTMLCanvasElement>("#viewerCanvas")!;
  const modelSelect = root.querySelector<HTMLSelectElement>("#modelSelect")!;
  const engineToggle = root.querySelector<HTMLInputElement>("#engineToggle")!;
  const statusLine = root.querySelector<HTMLSpanElement>("#statusLine")!;
  const bvField = root.querySelector<HTMLElement>("#bvField")!;
  const bvToggle = root.querySelector<HTMLInputElement>("#bvToggle")!;

  const overlay = createDiagnosticsOverlay();
  root.appendChild(overlay.element);

  const groups = {
    showcase: document.createElement("optgroup"),
    gltf21: document.createElement("optgroup")
  };
  groups.showcase.label = "KHR_interactivity showcase";
  groups.gltf21.label = "glTF 2.1";
  modelSelect.append(groups.showcase, groups.gltf21);
  for (const model of MODELS) {
    const option = document.createElement("option");
    option.value = model.id;
    option.textContent = model.label;
    groups[model.group ?? "showcase"].appendChild(option);
  }
  modelSelect.value = initialModelId;

  // --- renderer / scene / camera / controls (built once; models load into
  // and out of `scene` as the dropdown/toggle change) ---
  const renderer = new WebGPURenderer({ canvas, antialias: true, forceWebGL });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  let rendererReady = false;
  try {
    await renderer.init();
    rendererReady = true;
  } catch (error) {
    statusLine.textContent = `Renderer init failed: ${error instanceof Error ? error.message : String(error)}`;
    console.error("[gltfi-demo] renderer.init() failed:", error);
  }

  // `Backend`'s base type doesn't declare isWebGPUBackend/isWebGLBackend
  // (only its two concrete subclasses do — see three's own
  // src/renderers/{webgpu/WebGPUBackend,webgl-fallback/WebGLBackend}.d.ts),
  // so this is a runtime duck-type read, not a narrowed type.
  const activeBackend = renderer.backend as unknown as { isWebGPUBackend?: boolean; isWebGLBackend?: boolean };
  const backendLabel = forceWebGL
    ? "WebGL2 (forced via ?webgl=1)"
    : activeBackend.isWebGPUBackend
      ? "WebGPU"
      : activeBackend.isWebGLBackend
        ? "WebGL2 (auto fallback)"
        : "unknown";

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x11141a);

  // Lighting: hemisphere (sky/ground fill) + directional (a clear key light
  // and shadow-ready direction) — the plan calls this out explicitly since
  // corpus models may ship with no lights of their own at all (GLTFLoader
  // does natively parse KHR_lights_punctual when a Model declares it, but
  // several showcase Models don't).
  const hemisphereLight = new THREE.HemisphereLight(0xffffff, 0x30323a, 1.1);
  const directionalLight = new THREE.DirectionalLight(0xffffff, 2.2);
  directionalLight.position.set(3, 6, 4);
  scene.add(hemisphereLight, directionalLight);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
  camera.position.set(2, 2, 3);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;

  function resize(): void {
    const width = Math.max(1, root.clientWidth);
    const height = Math.max(1, root.clientHeight - (root.querySelector(".toolbar")?.clientHeight ?? 0));
    renderer.setSize(width, height, false);
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
  }
  window.addEventListener("resize", resize);

  // --- per-model state (rebuilt every load) ---
  let modelRoot: THREE.Object3D | null = null;
  let host: ThreeInteractivityHost | null = null;
  let tables: IndexTables | null = null;
  let picker: Picker | null = null;
  let mixer: THREE.AnimationMixer | null = null;
  let bvHelpers: BoundingVolumeHelpers | null = null;
  let currentModel = findModel(initialModelId)!;
  let loadToken = 0;

  const tickAvg = createRollingAverage();
  let hoveredNodeIndex = -1;
  let selectedNodeIndex = -1;

  function nodeName(index: number): string | null {
    if (index < 0 || !tables) {
      return null;
    }
    const object = tables.nodeByIndex[index];
    return object ? `${object.name || "(unnamed)"} [${index}]` : `node ${index}`;
  }

  function teardownModel(): void {
    if (modelRoot) {
      scene.remove(modelRoot);
      disposeObject3D(modelRoot);
      modelRoot = null;
    }
    host?.dispose();
    host = null;
    mixer?.stopAllAction();
    mixer = null;
    bvHelpers?.dispose();
    bvHelpers = null;
    tables = null;
    picker = null;
    hoveredNodeIndex = -1;
    selectedNodeIndex = -1;
    tickAvg.reset();
  }

  async function loadModel(id: string): Promise<void> {
    const model = findModel(id);
    if (!model) {
      return;
    }
    currentModel = model;
    const token = ++loadToken;
    statusLine.textContent = `Loading ${model.label}...`;

    let glbBuffer: ArrayBuffer;
    try {
      const response = await fetch(model.file);
      if (!response.ok) {
        throw new Error(`fetch ${model.file} failed: ${response.status}`);
      }
      glbBuffer = await response.arrayBuffer();
    } catch (error) {
      if (token !== loadToken) return;
      statusLine.textContent = `Load failed: ${error instanceof Error ? error.message : String(error)}`;
      console.error("[gltfi-demo] model fetch failed:", error);
      return;
    }
    if (token !== loadToken) return; // a newer load started while we were fetching

    const loader = new GLTFLoader();
    const baseUrl = new URL(".", new URL(model.file, location.href)).href;
    let loadedTables: IndexTables | undefined;
    registerInteractivity(loader, {
      onTables: (t) => {
        loadedTables = t;
      }
    });

    let gltf: { scene: THREE.Object3D; animations: THREE.AnimationClip[]; parser: any };
    try {
      // registerInteractivity patched loader.parse: glTF 2.1 input (GLBv3,
      // core visible/emissiveStrength, external assets, ...) is prepared first.
      gltf = await loader.parseAsync(glbBuffer, baseUrl);
    } catch (error) {
      if (token !== loadToken) return;
      statusLine.textContent = `Parse failed: ${error instanceof Error ? error.message : String(error)}`;
      console.error("[gltfi-demo] GLTFLoader.parse failed:", error);
      return;
    }
    if (token !== loadToken) return;

    teardownModel();

    modelRoot = gltf.scene;
    scene.add(modelRoot);
    frameCameraOnObject(camera, controls.target, modelRoot);
    camera.updateProjectionMatrix();
    controls.update();

    if (!loadedTables) {
      // Should not happen (registerInteractivity's plugin always runs
      // afterRoot), but fail soft into a non-interactive view rather than
      // throwing, so at least the model still renders.
      statusLine.textContent = `${model.label}: loaded (no interactivity tables — plugin did not run?)`;
    } else {
      tables = loadedTables;
      const is21 = model.group === "gltf21";
      bvField.hidden = !is21;
      if (is21) {
        bvHelpers = createBoundingVolumeHelpers(loadedTables, { visible: bvToggle.checked });
        // 2.1 fixtures carry plain glTF animations (e.g. the `visible` channel).
        if (gltf.animations.length > 0) {
          mixer = new THREE.AnimationMixer(gltf.scene);
          for (const clip of gltf.animations) mixer.clipAction(clip).play();
        }
      }
      if (engineToggle.checked) {
        try {
          host = new ThreeInteractivityHost({
            gltf: gltf.parser.json,
            parser: gltf.parser,
            scene: gltf.scene,
            tables: loadedTables,
            glbBuffer,
            camera
          });
        } catch (error) {
          // e.g. the 2.1 fixtures: valid assets without a KHR_interactivity graph.
          if (!is21) throw error;
        }
        host?.start();
        picker = createInteractivityPicker(
          loadedTables,
          {
            select: (nodeIndex, point, rayOrigin) => {
              selectedNodeIndex = nodeIndex;
              host?.select(nodeIndex, point, rayOrigin);
            },
            hover: (nodeIndex, point) => {
              hoveredNodeIndex = nodeIndex;
              host?.hover(nodeIndex, point);
            }
          },
          () => host?.nestedPickOwners() ?? []
        );
      }
      statusLine.textContent = `${model.label}: loaded (${tables.nodeByIndex.filter(Boolean).length} interactive nodes).`;
    }
  }

  // --- engine on/off toggle: dispose + reload resets state entirely ---
  engineToggle.addEventListener("change", () => {
    void loadModel(currentModel.id);
  });
  bvToggle.addEventListener("change", () => bvHelpers?.setVisible(bvToggle.checked));
  modelSelect.addEventListener("change", () => {
    void loadModel(modelSelect.value);
  });

  // --- picking (hover on move, select on click-without-drag) ---
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  let dragStart: { x: number; y: number } | null = null;
  let isDragging = false;

  function updatePointerNdc(clientX: number, clientY: number): void {
    const rect = renderer.domElement.getBoundingClientRect();
    pointerNdc.x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  }

  renderer.domElement.addEventListener("pointerdown", (event) => {
    dragStart = { x: event.clientX, y: event.clientY };
    isDragging = true;
  });
  renderer.domElement.addEventListener("pointermove", (event) => {
    updatePointerNdc(event.clientX, event.clientY);
    if (picker && modelRoot) {
      raycaster.setFromCamera(pointerNdc, camera);
      picker.pickAndHover(raycaster, modelRoot);
    }
  });
  window.addEventListener("pointerup", (event) => {
    if (isDragging && dragStart) {
      const dx = event.clientX - dragStart.x;
      const dy = event.clientY - dragStart.y;
      if (Math.hypot(dx, dy) < 4 && picker && modelRoot) {
        updatePointerNdc(event.clientX, event.clientY);
        raycaster.setFromCamera(pointerNdc, camera);
        picker.pickAndSelect(raycaster, modelRoot, camera.position.toArray());
      }
    }
    isDragging = false;
    dragStart = null;
  });

  // --- rAF loop: interactivity tick + render ---
  let lastTime = performance.now();
  function animate(now: number): void {
    requestAnimationFrame(animate);
    const dt = Math.min(Math.max((now - lastTime) / 1000, 0), 0.25);
    lastTime = now;

    controls.update();
    mixer?.update(dt);

    let tickMsAvg: number | null = null;
    if (host) {
      const t0 = performance.now();
      host.tick(dt);
      host.consumeDirty();
      tickMsAvg = tickAvg.push(performance.now() - t0);
    }

    overlay.update({
      modelLabel: currentModel.label,
      backendLabel,
      engineEnabled: engineToggle.checked,
      tickMsAvg,
      unhandledPointers: host?.diagnostics().unknownPointers ?? [],
      hoveredNodeName: nodeName(hoveredNodeIndex),
      selectedNodeName: nodeName(selectedNodeIndex)
    });

    if (rendererReady) {
      renderer.render(scene, camera);
    }
  }

  resize();
  new ResizeObserver(resize).observe(root);
  requestAnimationFrame(animate);

  await loadModel(initialModelId);
}
