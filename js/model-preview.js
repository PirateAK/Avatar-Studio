/* 3D model preview (test). Loads a generated GLB 2.0 file with a small local
   parser on top of the vendored Three.js module. Opens from the Arena toolbar
   "View 3D test" button; the renderer and model load lazily on first open. */
import * as THREE from './vendor/three/three.module.js';
import { storage } from './storage.js';

export const BUILTIN_MODEL_ID = 'builtin:beast1';
export const TEST_MODEL_URL = './renders/beast_test/Beast_1.glb';
const MODEL_SELECTION_KEY = 'arena-model-selection';
const DEFAULT_VIEW = { radius: 4.1, theta: Math.PI / 4, phi: Math.PI / 2.7 };
const $ = selector => document.querySelector(selector);

const COMPONENTS = {
  5120: { bytes: 1, read: (v, o) => v.getInt8(o), norm: 127 },
  5121: { bytes: 1, read: (v, o) => v.getUint8(o), norm: 255 },
  5122: { bytes: 2, read: (v, o) => v.getInt16(o, true), norm: 32767 },
  5123: { bytes: 2, read: (v, o) => v.getUint16(o, true), norm: 65535 },
  5125: { bytes: 4, read: (v, o) => v.getUint32(o, true), norm: 4294967295 },
  5126: { bytes: 4, read: (v, o) => v.getFloat32(o, true), norm: 1 },
};
const TYPE_WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

/* ---------- GLB parsing ---------- */

export async function parseGlb(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) {
    throw new Error('This file is not a valid GLB 2.0 model.');
  }
  let offset = 12, json = null, binary = null;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
    offset += 8;
    if (offset + length > bytes.length) throw new Error('The GLB file is truncated.');
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(bytes.subarray(offset, offset + length)));
    if (type === 0x004e4942) binary = bytes.subarray(offset, offset + length);
    offset += length;
  }
  if (!json || !binary) throw new Error('The GLB is missing its scene or geometry data.');

  const bufferView = index => {
    const def = json.bufferViews?.[index];
    if (!def || def.buffer !== 0) throw new Error('Unsupported GLB buffer view.');
    return def;
  };

  const accessor = index => {
    const def = json.accessors?.[index];
    if (!def || def.sparse) throw new Error('Unsupported GLB geometry accessor.');
    const component = COMPONENTS[def.componentType], width = TYPE_WIDTH[def.type];
    if (!component || !width) throw new Error('Unsupported GLB geometry format.');
    const bv = bufferView(def.bufferView);
    const stride = bv.byteStride || component.bytes * width;
    const first = (bv.byteOffset || 0) + (def.byteOffset || 0);
    const isIndex = def.type === 'SCALAR' && def.componentType !== 5126;
    const result = isIndex ? new Uint32Array(def.count) : new Float32Array(def.count * width);
    for (let i = 0; i < def.count; i++) {
      for (let c = 0; c < width; c++) {
        let value = component.read(view, first + i * stride + c * component.bytes);
        if (def.normalized && def.componentType !== 5126) {
          value = Math.max(value / component.norm, def.componentType === 5120 || def.componentType === 5122 ? -1 : 0);
        }
        result[i * width + c] = value;
      }
    }
    return { data: result, width, count: def.count };
  };

  const textureLoader = new THREE.TextureLoader();
  const objectUrls = [];
  const textureCache = new Map();
  const loadTexture = (index, colorSpace) => {
    const key = `${index}:${colorSpace}`;
    if (!textureCache.has(key)) {
      textureCache.set(key, (async () => {
        const textureDef = json.textures?.[index];
        const imageDef = json.images?.[textureDef?.source];
        if (!imageDef?.bufferView || !imageDef.mimeType) return null;
        const bv = bufferView(imageDef.bufferView);
        const start = bv.byteOffset || 0;
        const blob = new Blob([binary.subarray(start, start + bv.byteLength)], { type: imageDef.mimeType });
        const objectUrl = URL.createObjectURL(blob);
        objectUrls.push(objectUrl);
        const texture = await textureLoader.loadAsync(objectUrl);
        texture.colorSpace = colorSpace;
        texture.flipY = false;
        texture.needsUpdate = true;
        return texture;
      })());
    }
    return textureCache.get(key);
  };

  const materials = await Promise.all((json.materials || []).map(async materialDef => {
    const pbr = materialDef.pbrMetallicRoughness || {};
    const tint = pbr.baseColorFactor || [1, 1, 1, 1];
    const map = pbr.baseColorTexture ? await loadTexture(pbr.baseColorTexture.index, THREE.SRGBColorSpace) : null;
    const normalMap = materialDef.normalTexture ? await loadTexture(materialDef.normalTexture.index, THREE.NoColorSpace) : null;
    const metalRough = pbr.metallicRoughnessTexture ? await loadTexture(pbr.metallicRoughnessTexture.index, THREE.NoColorSpace) : null;
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color(tint[0], tint[1], tint[2]),
      map,
      normalMap,
      metalnessMap: metalRough,
      roughnessMap: metalRough,
      transparent: materialDef.alphaMode === 'BLEND',
      opacity: tint[3] ?? 1,
      metalness: pbr.metallicFactor ?? 0.15,
      roughness: pbr.roughnessFactor ?? 0.78,
      side: materialDef.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
    });
  }));
  if (!materials.length) materials.push(new THREE.MeshStandardMaterial({ color: '#73806c', roughness: 0.8 }));

  const makeMesh = meshDef => {
    const group = new THREE.Group();
    for (const primitive of meshDef.primitives || []) {
      if (primitive.mode !== undefined && primitive.mode !== 4) continue;
      const geometry = new THREE.BufferGeometry();
      for (const [gltfName, threeName] of [['POSITION', 'position'], ['NORMAL', 'normal'], ['TEXCOORD_0', 'uv']]) {
        const id = primitive.attributes?.[gltfName];
        if (id === undefined) continue;
        const attr = accessor(id);
        geometry.setAttribute(threeName, new THREE.BufferAttribute(attr.data, attr.width));
      }
      if (primitive.indices !== undefined) geometry.setIndex(new THREE.BufferAttribute(accessor(primitive.indices).data, 1));
      if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
      geometry.computeBoundingBox();
      const material = materials[primitive.material] || materials[0];
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  };

  const makeNode = (index, path = new Set()) => {
    if (path.has(index)) throw new Error('The GLB contains a cyclic node hierarchy.');
    const def = json.nodes?.[index];
    const node = new THREE.Group();
    if (!def) return node;
    node.name = def.name || `node-${index}`;
    if (def.matrix) {
      node.matrix.fromArray(def.matrix);
      node.matrix.decompose(node.position, node.quaternion, node.scale);
    } else {
      if (def.translation) node.position.fromArray(def.translation);
      if (def.rotation) node.quaternion.fromArray(def.rotation);
      if (def.scale) node.scale.fromArray(def.scale);
    }
    if (def.mesh !== undefined) node.add(makeMesh(json.meshes[def.mesh]));
    const nextPath = new Set(path).add(index);
    for (const child of def.children || []) node.add(makeNode(child, nextPath));
    return node;
  };

  const root = new THREE.Group();
  const sceneDef = json.scenes?.[json.scene || 0];
  for (const nodeIndex of sceneDef?.nodes || []) root.add(makeNode(nodeIndex));
  if (!root.children.length) throw new Error('No renderable meshes were found in the GLB.');
  root.userData.objectUrls = objectUrls;
  return root;
}

let testModelBufferPromise = null;
export async function listAvailableModels() {
  const imported = await storage.listModels();
  return [{ id: BUILTIN_MODEL_ID, name: 'Beast_1 (bundled)', size: 0, builtin: true }, ...imported];
}

export async function selectedModelId() {
  const rec = await storage.get('session', MODEL_SELECTION_KEY);
  const id = rec?.modelId || BUILTIN_MODEL_ID;
  if (id === BUILTIN_MODEL_ID || (await storage.listModels()).some(model => model.id === id)) return id;
  return BUILTIN_MODEL_ID;
}

export async function populateModelSelect(select) {
  if (!select) return;
  const models = await listAvailableModels();
  const selected = await selectedModelId();
  select.replaceChildren(...models.map(model => {
    const option = document.createElement('option');
    option.value = model.id;
    option.textContent = model.builtin ? model.name : `${model.name} · ${(model.size / 1048576).toFixed(1)} MB`;
    return option;
  }));
  select.value = models.some(model => model.id === selected) ? selected : BUILTIN_MODEL_ID;
}

export async function selectModel(id) {
  await storage.put('session', { id: MODEL_SELECTION_KEY, modelId: id });
  window.dispatchEvent(new CustomEvent('modelselectionchange', { detail: { id } }));
  return id;
}

export async function loadModelBuffer(id = null) {
  const modelId = id || await selectedModelId();
  if (modelId === BUILTIN_MODEL_ID) {
    if (!testModelBufferPromise) {
      testModelBufferPromise = fetch(TEST_MODEL_URL, { cache: 'no-store' }).then(response => {
        if (!response.ok) throw new Error(`Could not load the model (${response.status}).`);
        return response.arrayBuffer();
      }).catch(error => { testModelBufferPromise = null; throw error; });
    }
    return (await testModelBufferPromise).slice(0);
  }
  const record = await storage.getModel(modelId);
  if (!record?.data) throw new Error('This saved model is missing. Remove it from the Library and import it again.');
  return record.data instanceof Blob ? record.data.arrayBuffer() : record.data.slice(0);
}

export async function loadTestModel(modelId = null) {
  return parseGlb(await loadModelBuffer(modelId));
}

export async function renderModelThumbnail(buffer) {
  const model = await parseGlb(buffer.slice(0));
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(256, 192, false);
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x14181d, 0);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xe8efff, 0x43443e, 1.8));
    const key = new THREE.DirectionalLight(0xffedcf, 2.2);
    key.position.set(3, 5, 6); scene.add(key);
    scene.add(model);
    model.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(model);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const extent = Math.max(size.x, size.y, size.z, 0.001);
    const scale = 1.7 / extent;
    model.scale.setScalar(scale);
    model.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
    scene.updateMatrixWorld(true);
    const camera = new THREE.PerspectiveCamera(36, 256 / 192, 0.01, 100);
    camera.position.set(2.5, 1.7, 3.2);
    camera.lookAt(0, 0, 0);
    renderer.render(scene, camera);
    return { thumb: renderer.domElement.toDataURL('image/jpeg', 0.72), size };
  } finally {
    renderer?.dispose();
    disposeGlb(model);
  }
}

export function fitModelForArena(model, width, height, yaw = 0) {
  const fitted = new THREE.Group();
  const oriented = new THREE.Group();
  oriented.rotation.y = yaw;
  oriented.add(model);
  fitted.add(oriented);
  fitted.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(fitted);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const scale = Math.min(width / Math.max(size.x, 0.001), height / Math.max(size.y, 0.001));
  fitted.scale.setScalar(scale);
  fitted.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
  return fitted;
}

export function disposeGlb(model) {
  if (!model) return;
  const textures = new Set(), objectUrls = new Set();
  model.traverse(object => {
    object.geometry?.dispose();
    object.userData?.objectUrls?.forEach(url => objectUrls.add(url));
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
      material.dispose();
    }
  });
  textures.forEach(texture => texture.dispose());
  objectUrls.forEach(url => URL.revokeObjectURL(url));
}

/* ---------- viewer (created on first open) ---------- */

let viewer = null;

function createViewer(host) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.domElement.className = 'model-canvas';
  host.append(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#11151a');
  const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 100);

  scene.add(new THREE.HemisphereLight(0xc9d6e1, 0x32342d, 2.0));
  const keyLight = new THREE.DirectionalLight(0xffe6c3, 3.0);
  keyLight.position.set(3.5, 6, 4);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0x9db6cf, 1.2);
  fillLight.position.set(-4, 2, -3);
  scene.add(fillLight);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(200, 200),
    new THREE.MeshStandardMaterial({ color: '#252a2c', roughness: 0.95, metalness: 0.05 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const grid = new THREE.GridHelper(8, 32, 0x56605e, 0x343b3a);
  grid.position.y = 0.003;
  scene.add(grid);

  const state = {
    renderer, scene, camera, floor, grid, host,
    modelRoot: null,
    target: new THREE.Vector3(0, 0.9, 0),
    ...DEFAULT_VIEW,
    frameId: 0,
    running: false,
  };

  state.placeCamera = () => {
    camera.position.set(
      state.target.x + state.radius * Math.sin(state.phi) * Math.sin(state.theta),
      state.target.y + state.radius * Math.cos(state.phi),
      state.target.z + state.radius * Math.sin(state.phi) * Math.cos(state.theta),
    );
    camera.lookAt(state.target);
  };
  state.resetView = () => {
    state.radius = DEFAULT_VIEW.radius;
    state.theta = DEFAULT_VIEW.theta;
    state.phi = DEFAULT_VIEW.phi;
    state.placeCamera();
  };
  state.fit = () => {
    const width = host.clientWidth, height = host.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  state.render = () => {
    if (!state.running) return;
    state.frameId = requestAnimationFrame(state.render);
    renderer.render(scene, camera);
  };
  state.start = () => {
    if (state.running) return;
    state.running = true;
    state.fit();
    state.render();
  };
  state.stop = () => {
    state.running = false;
    cancelAnimationFrame(state.frameId);
  };

  state.resetView();
  bindOrbit(state);
  return state;
}

function bindOrbit(state) {
  const el = state.renderer.domElement;
  let dragging = false, lastX = 0, lastY = 0;
  el.addEventListener('pointerdown', event => {
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    el.setPointerCapture(event.pointerId);
  });
  el.addEventListener('pointermove', event => {
    if (!dragging) return;
    state.theta -= (event.clientX - lastX) * 0.008;
    state.phi = THREE.MathUtils.clamp(state.phi + (event.clientY - lastY) * 0.008, 0.18, Math.PI - 0.18);
    lastX = event.clientX;
    lastY = event.clientY;
    state.placeCamera();
  });
  const endDrag = () => { dragging = false; };
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', endDrag);
  el.addEventListener('wheel', event => {
    event.preventDefault();
    state.radius = THREE.MathUtils.clamp(state.radius * Math.exp(event.deltaY * 0.001), 2.4, 10);
    state.placeCamera();
  }, { passive: false });
}

function disposeModel(state) {
  const root = state.modelRoot;
  if (!root) return;
  state.scene.remove(root);
  root.traverse(object => {
    object.geometry?.dispose();
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      for (const value of Object.values(material)) {
        if (value?.isTexture) value.dispose();
      }
      material.dispose();
    }
  });
  root.userData.objectUrls?.forEach(url => URL.revokeObjectURL(url));
  state.modelRoot = null;
}

async function loadModel(state, setStatus, reloadButton, modelId = null) {
  setStatus('Loading selected GLB…');
  reloadButton.disabled = true;
  try {
    const id = modelId || await selectedModelId();
    const choices = await listAvailableModels();
    const choice = choices.find(item => item.id === id) || choices[0];
    const next = await loadTestModel(id);
    disposeModel(state);
    state.modelRoot = next;
    state.scene.add(next);

    const bounds = new THREE.Box3().setFromObject(next);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const scale = 2.15 / Math.max(size.x, size.y, size.z, 0.001);
    next.scale.setScalar(scale);
    next.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);

    const floorY = 0;
    state.floor.position.y = floorY - 0.012;
    state.grid.position.y = floorY - 0.008;
    state.target.set(0, Math.max(size.y * scale * 0.48, 0.7), 0);
    state.resetView();
    $('#modelPreviewTitle').textContent = choice.name;
    setStatus(`Loaded · ${size.x.toFixed(2)} × ${size.y.toFixed(2)} × ${size.z.toFixed(2)} model units`, 'ok');
  } catch (error) {
    console.error(error);
    setStatus(`${error.message}`, 'error');
  } finally {
    reloadButton.disabled = false;
  }
}

/* ---------- wiring ---------- */

export function initModelPreview() {
  const openButton = $('#modelPreview');
  const dialog = $('#modelPreviewDialog');
  const host = $('#modelCanvas');
  const status = $('#modelStatus');
  const closeButton = $('#closeModelPreview');
  const resetButton = $('#resetView');
  const reloadButton = $('#retryModel');
  const modelSelect = $('#previewModelSelect');
  if (!openButton || !dialog || !host) return;

  const setStatus = (text, kind = '') => {
    status.textContent = text;
    status.dataset.state = kind;
  };

  let loadedModelId = '';

  const refreshSelects = async () => {
    await populateModelSelect(modelSelect);
    await populateModelSelect($('#arena3DModel'));
  };
  refreshSelects();

  const open = async () => {
    dialog.hidden = false;
    if (!viewer) viewer = createViewer(host);
    viewer.start();
    const id = await selectedModelId();
    if (loadedModelId !== id) {
      loadedModelId = id;
      await loadModel(viewer, setStatus, reloadButton, id);
    }
    closeButton.focus();
  };

  const close = () => {
    dialog.hidden = true;
    viewer?.stop();
    openButton.focus();
  };

  openButton.addEventListener('click', open);
  closeButton.addEventListener('click', close);
  modelSelect?.addEventListener('change', () => selectModel(modelSelect.value));
  window.addEventListener('modelselectionchange', async event => {
    await refreshSelects();
    const id = event.detail?.id || await selectedModelId();
    if (viewer && !dialog.hidden) {
      loadedModelId = id;
      await loadModel(viewer, setStatus, reloadButton, id);
    }
  });
  window.addEventListener('librarychange', refreshSelects);
  resetButton.addEventListener('click', () => viewer?.resetView());
  reloadButton.addEventListener('click', async () => {
    if (viewer) {
      loadedModelId = await selectedModelId();
      loadModel(viewer, setStatus, reloadButton, loadedModelId);
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !dialog.hidden) close();
  });

  let resizeFrame = 0;
  const observer = new ResizeObserver(() => {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; viewer?.fit(); });
  });
  observer.observe(host);
}
