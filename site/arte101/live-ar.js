import * as THREE from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { GLTFLoader } from './vendor/gltf-loader-r186/GLTFLoader.js';
import { Compiler } from './vendor/mindar/mindar-image.prod.js';
import { MindARThree } from './vendor/mindar/mindar-image-three.prod.js';
import { buildPreparedArtworkCanvas, traceArtworkCanvasToSvg } from './pipeline.js';
import { readArExperience, validateMindTarget } from './project-handoff.js';

const $ = (id) => document.getElementById(id);
const image = new Image();
const projectParams = new URLSearchParams(location.search);
const hasProjectParameter = projectParams.has('project');
const projectId = projectParams.get('project');
const compileButton = $('compile');
const startButton = $('start');
const stopButton = $('stop');
const progress = $('progress');
const status = $('status');
let targetBlobUrl = '';
let mindar = null;
let model = null;
let anchor = null;
let cameraStarting = false;
let project = null;
let posterUrl = '';
let mediaUrl = '';
let mediaElement = null;
let mediaTexture = null;
let swatchTextures = [];
let animatedTextureWarning = '';

async function loadProjectContext() {
  compileButton.disabled = true;
  if (!hasProjectParameter) {
    image.src = './assets/arte101-hi-lettering.svg';
    $('posterPreview').alt = 'HI lettering poster target';
    compileButton.disabled = false;
    setStatus('The sample poster is ready. Compile its target to begin.');
    return;
  }
  if (!projectId) {
    $('posterPreview').removeAttribute('src');
    $('posterPreview').alt = 'Project link is incomplete';
    $('targetDownload').hidden = true;
    $('compileTitle').textContent = 'Project link is incomplete';
    $('compileNote').textContent = 'Return to the workshop and create a new AR project link.';
    compileButton.disabled = true;
    setStatus('This project link has no project ID. Return to the workshop and open the project again.');
    return;
  }
  try {
    project = await readArExperience(projectId);
    if (!project) throw new Error('This project is not stored in this browser. Open it from the studio on the same device and browser.');
    let targetWarning = '';
    let hasValidTarget = false;
    if (project.mindTarget instanceof ArrayBuffer && project.mindTarget.byteLength > 0) {
      try {
        validateMindTarget(project.mindTarget);
        hasValidTarget = true;
      } catch (targetError) {
        targetWarning = `${targetError.message} Compile a fresh target before camera tracking.`;
      }
    }
    posterUrl = URL.createObjectURL(project.artwork);
    image.src = posterUrl;
    $('posterPreview').src = posterUrl;
    $('posterPreview').alt = `${project.title} poster target`;
    $('targetDownload').href = posterUrl;
    $('targetDownload').download = `${project.title || 'artwork'}-target.png`;
    $('compileTitle').textContent = `1. Compile ${project.title || 'this target'}`;
    $('compileNote').textContent = `Print this exact artwork at ${project.printWidthMm || 150} mm wide.`;
    $('cameraNote').textContent = 'Open the studio on this device, then launch this project. Allow camera access when asked.';
    document.title = `${project.title || 'AR project'} · Live MindAR`;
    if (hasValidTarget) {
      model = await loadProjectModel();
      await loadSwatchTextures();
      try { await prepareAnimatedTexture(); } catch (mediaError) {
        animatedTextureWarning = `${mediaError.message} The saved model texture remains active.`;
      }
      applyLayerTextures();
      targetBlobUrl = URL.createObjectURL(new Blob([project.mindTarget], { type:'application/octet-stream' }));
      startButton.disabled = false;
      $('compileNote').textContent += ' The attached .mind file must match this exact poster.';
      setStatus(['Your poster, model, and attached MindAR target are ready. Print the poster, then start the camera.', animatedTextureWarning].filter(Boolean).join(' '));
    } else {
      startButton.disabled = true;
      setStatus(targetWarning || 'Your studio poster and 3D model are ready. Compile the target, then start the camera.');
    }
    compileButton.disabled = false;
  } catch (error) {
    $('posterPreview').removeAttribute('src');
    $('posterPreview').alt = 'Project artwork is unavailable';
    $('targetDownload').hidden = true;
    compileButton.disabled = true;
    setStatus(error.message || 'This project could not load. Return to the studio and open it again.');
  }
}

async function loadProjectModel() {
  if (!project?.model) return createExtrusion();
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(await project.model.arrayBuffer(), '');
  const loadedModel = gltf.scene;
  if (project.settings?.extWireframe) {
    loadedModel.traverse((object) => {
      if (!object.isMesh) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        material.wireframe = true;
        material.needsUpdate = true;
      }
    });
  }
  const frame = project.arFrameMap;
  if (frame?.width > 0 && frame?.height > 0 && frame?.normScale > 0) {
    const size = 1 / (frame.normScale * frame.width);
    const minX = Number(frame.minX) || 0;
    const minY = Number(frame.minY) || 0;
    loadedModel.scale.setScalar(size);
    loadedModel.position.set(
      (frame.centerX - minX - frame.width / 2) / frame.width,
      (frame.height / 2 - (frame.centerY - minY)) / frame.width,
      0,
    );
    loadedModel.rotation.x = 0;
  }
  return loadedModel;
}

function findLayerId(object) {
  for (let node = object; node; node = node.parent) {
    if (node.userData?.layerId) return node.userData.layerId;
  }
  return null;
}

async function loadSwatchTextures() {
  const loadedTextures = [];
  try {
    for (const blob of project?.swatches || []) {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      try {
        img.src = url;
        await img.decode();
        const texture = new THREE.Texture(img);
        texture.colorSpace = THREE.SRGBColorSpace;
        // Studio CanvasTexture media uses the default flipY=true orientation.
        // GLB texture images already contain the exporter's vertical flip.
        texture.flipY = true;
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        texture.needsUpdate = true;
        loadedTextures.push(texture);
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    swatchTextures = loadedTextures;
  } catch (error) {
    loadedTextures.forEach((texture) => texture.dispose());
    swatchTextures = [];
    throw error;
  }
}

function applyLayerTextures(elapsedSec = 0) {
  const assignments = project?.layerTextureAssignments || {};
  model?.traverse((object) => {
    if (!object.isMesh) return;
    const mode = assignments[findLayerId(object)];
    if (!mode || mode === 'none') return;
    let texture = null;
    if (mode === 'cycle') {
      const interval = Math.max(0.4, Number(project?.settings?.mindCycleSec) || 2.5);
      texture = swatchTextures[Math.floor(elapsedSec / interval) % Math.max(1, swatchTextures.length)] || null;
    } else if (mode.startsWith('swatch-')) {
      texture = swatchTextures[Number(mode.slice(7))] || null;
    } else if (mode === 'media') {
      texture = mediaTexture;
    }
    if (!texture) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material.map !== texture) {
        material.map = texture;
        material.color.set('#ffffff');
        material.needsUpdate = true;
      }
    }
  });
}

async function prepareAnimatedTexture() {
  if (!project?.animatedMedia) return;
  animatedTextureWarning = '';
  const assignedLayers = new Set(Object.entries(project.layerTextureAssignments || {})
    .filter(([, mode]) => mode === 'media').map(([id]) => id));
  if (!assignedLayers.size) return;
  mediaUrl = URL.createObjectURL(project.animatedMedia);
  const mediaName = String(project.animatedMedia.name || '').toLowerCase();
  const isVideo = project.animatedMedia.type.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogg|ogv)$/i.test(mediaName);
  if (isVideo) {
    mediaElement = document.createElement('video');
    mediaElement.muted = true;
    mediaElement.loop = true;
    mediaElement.playsInline = true;
    mediaElement.preload = 'auto';
    mediaElement.src = mediaUrl;
    await new Promise((resolve, reject) => {
      mediaElement.addEventListener('loadeddata', resolve, { once: true });
      mediaElement.addEventListener('error', () => reject(new Error('The video format is not supported here.')), { once: true });
      mediaElement.load();
    });
    mediaTexture = new THREE.VideoTexture(mediaElement);
  } else {
    mediaElement = new Image();
    mediaElement.src = mediaUrl;
    await mediaElement.decode();
    mediaTexture = new THREE.CanvasTexture(mediaElement);
  }
  mediaTexture.colorSpace = THREE.SRGBColorSpace;
  mediaTexture.flipY = true;
  mediaTexture.wrapS = THREE.RepeatWrapping;
  mediaTexture.wrapT = THREE.RepeatWrapping;
  let matched = 0;
  model.traverse((object) => {
    if (!object.isMesh || !assignedLayers.has(findLayerId(object))) return;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      material.map = mediaTexture;
      material.needsUpdate = true;
    }
    matched++;
  });
  if (!matched) throw new Error('No extruded layers accepted the animated texture.');
}

function disposeAnimatedTexture() {
  mediaElement?.pause?.();
  mediaElement?.removeAttribute?.('src');
  mediaElement?.load?.();
  mediaTexture?.dispose();
  swatchTextures.forEach((texture) => texture.dispose());
  swatchTextures = [];
  if (mediaUrl) URL.revokeObjectURL(mediaUrl);
  mediaElement = null;
  mediaTexture = null;
  mediaUrl = '';
}

function disposeCompiledModel() {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  model?.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!material) continue;
      materials.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
    }
  });
  geometries.forEach((geometry) => geometry.dispose());
  materials.forEach((material) => material.dispose());
  textures.forEach((texture) => texture.dispose());
  model = null;
  anchor = null;
}

function disposeCompileAttempt() {
  disposeCompiledModel();
  disposeAnimatedTexture();
  if (targetBlobUrl) URL.revokeObjectURL(targetBlobUrl);
  targetBlobUrl = '';
  startButton.disabled = true;
}

function setStatus(message) { status.textContent = message; }

function ensureMindar() {
  if (mindar) return mindar;
  mindar = new MindARThree({ container:$('ar-container'), imageTargetSrc:targetBlobUrl, maxTrack:1, uiLoading:'no', uiScanning:'no', uiError:'no' });
  mindar.scene.add(new THREE.AmbientLight(0xffffff, 1.8));
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
  keyLight.position.set(-1, 2, 3);
  mindar.scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0xdceeff, 0.8);
  fillLight.position.set(2, -1, 1);
  mindar.scene.add(fillLight);
  anchor = mindar.addAnchor(0);
  anchor.group.add(model);
  anchor.onTargetFound = () => setStatus('Target found. Keep the printed image inside the camera view.');
  anchor.onTargetLost = () => setStatus('Target lost. Move the poster into a brighter, clearer view.');
  return mindar;
}

function stopTracks(video) {
  const stream = video?.srcObject;
  if (stream?.getTracks) stream.getTracks().forEach((track) => {
    try { track.stop(); } catch { /* continue cleanup after one track fails */ }
  });
  if (video) {
    video.srcObject = null;
    video.remove();
  }
}

function stopRuntime({ keepRenderer = true } = {}) {
  if (!mindar) return;
  const runtime = mindar;
  runtime.renderer?.setAnimationLoop(null);
  try {
    runtime.stop();
  } catch {
    try { runtime.controller?.stopProcessVideo?.(); } catch { /* no video process may exist yet */ }
    stopTracks(runtime.video);
  }
  if (runtime.video?.isConnected) stopTracks(runtime.video);
  runtime.video = null;
  try { runtime.controller?.dispose?.(); } catch { /* continue cleanup after worker disposal failure */ }
  runtime.controller = null;
  if (!keepRenderer) {
    runtime.renderer?.dispose();
    runtime.cssRenderer?.domElement.remove();
    runtime.renderer?.domElement.remove();
    mindar = null;
    anchor = null;
  }
}

async function createExtrusion() {
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(image, 0, 0);
  const prepared = buildPreparedArtworkCanvas(canvas, { rotate:0, brightness:100, contrast:108, invert:false });
  const traced = traceArtworkCanvasToSvg(prepared, { maxPx:768, colors:4, simplify:2, speckle:24, precision:2, bgTolerance:22, clearBg:true });
  if (!traced.pathCount) throw new Error('The poster trace has no closed shapes.');
  const parsed = new SVGLoader().parse(traced.svg);
  const root = new THREE.Group();
  const box = new THREE.Box3();
  const meshes = [];
  for (const path of parsed.paths) {
    const fill = path.userData?.style?.fill;
    if (!fill || fill === 'none') continue;
    const color = new THREE.Color().setStyle(fill);
    const shapes = path.toShapes(true);
    if (!shapes.length) continue;
    const geometry = new THREE.ExtrudeGeometry(shapes, { depth:32, bevelEnabled:true, bevelThickness:2.4, bevelSize:1.8, bevelSegments:2, curveSegments:8 });
    geometry.computeBoundingBox();
    box.union(geometry.boundingBox);
    const material = new THREE.MeshStandardMaterial({ color, roughness:.48, metalness:.04, side:THREE.DoubleSide });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    root.add(mesh);
    meshes.push(mesh);
  }
  if (!meshes.length || box.isEmpty()) throw new Error('MindAR found no filled vector regions to extrude.');
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  const scale = 0.92 / Math.max(size.x, size.y);
  root.position.set(-center.x * scale, center.y * scale, 0.035);
  root.scale.set(scale, -scale, scale);
  return root;
}

compileButton.addEventListener('click', async () => {
  if (cameraStarting || !stopButton.disabled) {
    setStatus('Stop the camera before compiling a new target.');
    return;
  }
  compileButton.disabled = true;
  startButton.disabled = true;
  if (mindar) stopRuntime({ keepRenderer:false });
  disposeCompiledModel();
  disposeAnimatedTexture();
  if (targetBlobUrl) URL.revokeObjectURL(targetBlobUrl);
  targetBlobUrl = '';
  progress.value = 0;
  setStatus('Compiling the poster image into a MindAR target…');
  try {
    await image.decode();
    model = await loadProjectModel();
    await loadSwatchTextures();
    try {
      await prepareAnimatedTexture();
    } catch (mediaError) {
      animatedTextureWarning = `${mediaError.message} The saved model texture remains active.`;
    }
    applyLayerTextures();
    const compiler = new Compiler();
    await compiler.compileImageTargets([image], (value) => {
      const percent = value > 1 ? value : value * 100;
      progress.value = Math.max(0, Math.min(100, Math.round(percent)));
    });
    const targetData = compiler.exportData();
    targetBlobUrl = URL.createObjectURL(new Blob([targetData], { type:'application/octet-stream' }));
    startButton.disabled = false;
    compileButton.disabled = false;
    progress.value = 100;
    setStatus([`Target compiled. Print ${project?.title || 'the linked poster'} at the shown width, then start the camera.`, animatedTextureWarning].filter(Boolean).join(' '));
  } catch (error) {
    disposeCompileAttempt();
    setStatus(`Compile failed: ${error.message || error}`);
    compileButton.disabled = false;
  }
});

startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  compileButton.disabled = true;
  cameraStarting = true;
  setStatus('Starting camera and MindAR image tracking…');
  try {
    const runtime = ensureMindar();
    $('preview').hidden = true;
    $('ar-container').hidden = false;
    document.body.classList.add('ar-active');
    try { await mediaElement?.play?.(); } catch { animatedTextureWarning = 'The browser blocked animated texture playback.'; }
    await runtime.start();
    runtime.resize();
    const startedAt = performance.now();
    runtime.renderer.setAnimationLoop(() => {
      if (mediaTexture && mediaElement instanceof Image) mediaTexture.needsUpdate = true;
      applyLayerTextures((performance.now() - startedAt) / 1000);
      runtime.renderer.render(runtime.scene, runtime.camera);
    });
    stopButton.disabled = false;
    cameraStarting = false;
    setStatus(['Camera ready. Point it at the printed poster.', animatedTextureWarning].filter(Boolean).join(' '));
  } catch (error) {
    try { stopRuntime(); } catch { /* restore controls even if runtime cleanup fails */ }
    try { mindar?.ui?.hideLoading?.(); } catch { /* camera denial can leave loading UI active */ }
    $('ar-container').hidden = true;
    document.body.classList.remove('ar-active');
    $('preview').hidden = false;
    stopButton.disabled = true;
    startButton.disabled = false;
    cameraStarting = false;
    compileButton.disabled = false;
    const blocked = ['NotAllowedError', 'PermissionDeniedError'].includes(error?.name);
    setStatus(blocked
      ? 'Camera access was denied. Allow access in browser site settings, then retry.'
      : error?.message
        ? `Camera start failed: ${error.message}. Check browser camera access, then retry.`
        : 'Camera did not start. Check browser camera access, then retry.');
  }
});

stopButton.addEventListener('click', () => {
  stopRuntime();
  $('ar-container').hidden = true;
  document.body.classList.remove('ar-active');
  $('preview').hidden = false;
  stopButton.disabled = true;
  startButton.disabled = false;
  compileButton.disabled = false;
  setStatus('Camera stopped. The compiled target remains ready for this session.');
});

window.addEventListener('beforeunload', () => {
  stopRuntime({ keepRenderer:false });
  if (targetBlobUrl) URL.revokeObjectURL(targetBlobUrl);
  if (posterUrl) URL.revokeObjectURL(posterUrl);
  disposeAnimatedTexture();
});

loadProjectContext();
