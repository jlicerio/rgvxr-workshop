import * as THREE from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';
import { Compiler } from './vendor/mindar/mindar-image.prod.js';
import { MindARThree } from './vendor/mindar/mindar-image-three.prod.js';
import { buildPreparedArtworkCanvas, traceArtworkCanvasToSvg } from './pipeline.js';

const $ = (id) => document.getElementById(id);
const image = new Image();
image.src = './assets/arte101-hi-lettering.svg';
const compileButton = $('compile');
const startButton = $('start');
const stopButton = $('stop');
const progress = $('progress');
const status = $('status');
let targetBlobUrl = '';
let mindar = null;
let model = null;
let anchor = null;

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
  mindar.renderer?.setAnimationLoop(null);
  try {
    mindar.stop();
  } catch {
    try { mindar.controller?.stopProcessVideo?.(); } catch { /* no video process may exist yet */ }
    stopTracks(mindar.video);
  }
  if (mindar.video?.isConnected) stopTracks(mindar.video);
  mindar.video = null;
  mindar.controller = null;
  if (!keepRenderer) {
    mindar.renderer?.dispose();
    mindar.cssRenderer?.domElement.remove();
    mindar.renderer?.domElement.remove();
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
  compileButton.disabled = true;
  progress.value = 0;
  setStatus('Compiling the poster image into a MindAR target…');
  try {
    await image.decode();
    model = await createExtrusion();
    const compiler = new Compiler();
    await compiler.compileImageTargets([image], (value) => { progress.value = Math.round(value * 100); });
    const targetData = compiler.exportData();
    targetBlobUrl = URL.createObjectURL(new Blob([targetData], { type:'application/octet-stream' }));
    startButton.disabled = false;
    progress.value = 100;
    setStatus('Target compiled. Print the linked poster at 100%, then start the camera.');
  } catch (error) {
    setStatus(`Compile failed: ${error.message || error}`);
    compileButton.disabled = false;
  }
});

startButton.addEventListener('click', async () => {
  startButton.disabled = true;
  setStatus('Starting camera and MindAR image tracking…');
  try {
    const runtime = ensureMindar();
    $('preview').hidden = true;
    $('ar-container').hidden = false;
    await runtime.start();
    runtime.renderer.setAnimationLoop(() => runtime.renderer.render(runtime.scene, runtime.camera));
    stopButton.disabled = false;
    setStatus('Camera ready. Point it at the printed poster.');
  } catch (error) {
    try { stopRuntime(); } catch { /* restore controls even if runtime cleanup fails */ }
    try { mindar?.ui?.hideLoading?.(); } catch { /* camera denial can leave loading UI active */ }
    $('ar-container').hidden = true;
    $('preview').hidden = false;
    stopButton.disabled = true;
    startButton.disabled = false;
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
  $('preview').hidden = false;
  stopButton.disabled = true;
  startButton.disabled = false;
  setStatus('Camera stopped. The compiled target remains ready for this session.');
});

window.addEventListener('beforeunload', () => {
  stopRuntime({ keepRenderer:false });
  if (targetBlobUrl) URL.revokeObjectURL(targetBlobUrl);
});
