/**
 * Real Three.js WebGL 3D extrusion & MindAR image-target anchor preview.
 * Mirrors color-merged ExtrudeGeometry + plate separation from extrude/source/src/lib/meshPlan.ts
 * and paint resolution from extrude/source/src/lib/svgPaint.ts.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { SVGLoader } from 'three/addons/SVGLoader.js';
import { GLTFExporter } from 'three/addons/GLTFExporter.js';
import { RoomEnvironment } from 'three/addons/RoomEnvironment.js';

const PLATE_SEPARATION = 0.001;

function clamp01(v) {
  return Math.min(1, Math.max(0, v));
}

function colorAlpha(fill) {
  if (!fill) return 1;
  const v = fill.trim().toLowerCase();
  if (v === 'transparent') return 0;
  if (v.startsWith('#')) {
    const hex = v.slice(1);
    if (hex.length === 4) return parseInt(hex[3] + hex[3], 16) / 255;
    if (hex.length === 8) return parseInt(hex.slice(6, 8), 16) / 255;
    return 1;
  }
  const m = v.match(/^(?:rgba?|hsla?)\((.*)\)$/);
  if (m) {
    const parts = m[1].split(/[,\s/]+/).filter(Boolean);
    if (parts.length === 4) {
      const a = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
      return Number.isFinite(a) ? clamp01(a) : 1;
    }
  }
  return 1;
}

function resolveSvgPaint(style, defaultColor = '#111111') {
  const fill = style?.fill;
  if (style?.visibility === 'hidden' || style?.visibility === 'collapse') return null;
  if (fill === 'none') return null;
  const opacity = clamp01((style?.fillOpacity ?? 1) * (style?.opacity ?? 1));
  if (opacity <= 0.01) return null;
  if (fill === undefined) return { color: new THREE.Color(defaultColor), opacity };
  const alpha = fill.trim().startsWith('url(') ? 1 : colorAlpha(fill);
  if (alpha <= 0.01) return null;
  const color = fill.trim().startsWith('url(') ? new THREE.Color('#ffffff') : new THREE.Color().setStyle(fill);
  return { color, opacity: opacity * alpha };
}

function opacityKey(value) {
  return Number(value).toPrecision(8);
}

function planMergedMeshes(shapesWithColor, stepZ = 0, layerMode = 'color') {
  const groups = new Map();
  const order = [];
  for (const item of shapesWithColor) {
    const hex = item.color.getHexString();
    const shapeKey = `${item.pathIndex ?? 0}-${item.shapeIndex ?? 0}`;
    const key = layerMode === 'shape'
      ? `shape-${shapeKey}|${hex}|${opacityKey(item.opacity)}`
      : `${hex}|${opacityKey(item.opacity)}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, colorHex: hex, color: item.color, opacity: item.opacity, shapes: [], shapeKey };
      groups.set(key, g);
      order.push(key);
    }
    g.shapes.push(item.shape);
  }
  return order.map((key, idx) => {
    const g = groups.get(key);
    const [pathIndex, shapeIndex] = g.shapeKey.split('-').map(Number);
    return {
      ...g,
      id: layerMode === 'shape'
        ? `shape-${g.shapeKey}-${g.colorHex}-${opacityKey(g.opacity)}`
        : `${g.colorHex}-${opacityKey(g.opacity)}`,
      name: layerMode === 'shape' ? `Path ${pathIndex + 1} · Shape ${shapeIndex + 1}` : `Color ${idx + 1}`,
      layerIndex: idx,
      zOffset: idx * stepZ + idx * PLATE_SEPARATION,
    };
  });
}

function applyPlanarUvs(geometry, bounds, uvScale) {
  const pos = geometry.attributes.position;
  if (!pos) return;
  const spanX = Math.max(1e-4, bounds.max.x - bounds.min.x);
  const spanY = Math.max(1e-4, bounds.max.y - bounds.min.y);
  const span = Math.max(spanX, spanY);
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    uvs[i * 2] = ((x - bounds.min.x) / span) * uvScale;
    uvs[i * 2 + 1] = ((y - bounds.min.y) / span) * uvScale;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

export class StudioStage3D {
  constructor(container) {
    this.container = container;
    this.disposed = false;
    this.mode = 'extrude'; // 'extrude' | 'mindar'
    this.autoRotateSpeed = 0.35;
    this.autoRotatePaused = false;
    this.webcamActive = false;
    this.swatchTextures = [null, null, null];
    this.activeTexMode = 'swatch-0';
    this.layerTextureAssignments = {};
    this.layerVisibility = {};
    this.layers = [];
    this.animatedMedia = null;
    this.animatedTexture = null;
    this.lastGifFrameMs = 0;
    this.cycleIntervalSec = 2.5;
    this.modelMaterials = [];
    this.stats = { meshes: 0, vertices: 0, triangles: 0 };

    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    // Studio environment reflections
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.envRT.texture;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(38, width / height, 0.05, 100);
    this.lastAspectBucket = width < height ? 'portrait' : 'landscape';
    this.camera.position.set(0.65, 0.85, 2.75);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.7;
    this.controls.maxDistance = 12;

    // Three-point studio rig
    this.hemiLight = new THREE.HemisphereLight(0xffffff, 0xd8d6ce, 0.95);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
    this.keyLight.position.set(2.4, 3.2, 2.8);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.bias = -0.0005;
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0xdff7ff, 1.1);
    this.rimLight.position.set(-2.6, 1.4, -2.2);
    this.scene.add(this.rimLight);

    // Subtle ground grid
    this.grid = new THREE.GridHelper(6, 24, 0x8a8a84, 0xd0d0c8);
    this.grid.position.y = -0.78;
    this.scene.add(this.grid);

    // Root groups
    this.rigGroup = new THREE.Group();
    this.scene.add(this.rigGroup);

    this.modelRoot = new THREE.Group();
    this.modelRoot.name = 'Arte101ExtrudedModel';
    this.rigGroup.add(this.modelRoot);

    this.targetCard = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, 1.6),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, metalness: 0.02, side: THREE.DoubleSide }),
    );
    this.targetCard.visible = false;
    this.targetCard.receiveShadow = true;
    this.rigGroup.add(this.targetCard);

    this.svgLoader = new SVGLoader();
    this.exporter = new GLTFExporter();
    this.clockStart = performance.now();

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.rafId = 0;
    this._tick();
  }

  resize() {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth || window.innerWidth);
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    const bucket = w < h ? 'portrait' : 'landscape';
    if (bucket !== this.lastAspectBucket) {
      this.lastAspectBucket = bucket;
      this.fitCamera();
    }
  }

  fitCamera() {
    const w = Math.max(1, this.container.clientWidth || window.innerWidth);
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    const aspect = w / h;
    const targetObj = this.mode === 'mindar' && this.targetCard.visible ? this.rigGroup : this.modelRoot;
    const box = new THREE.Box3().setFromObject(targetObj);
    const size = new THREE.Vector3(1.4, 1.4, 0.4);
    const center = new THREE.Vector3(0, 0, 0);
    if (!box.isEmpty()) {
      box.getSize(size);
      box.getCenter(center);
    }
    const radius = Math.max(0.75, size.length() * 0.52);
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * Math.max(0.32, aspect));
    const minTan = Math.min(Math.tan(vFov / 2), Math.tan(hFov / 2));
    const pad = aspect < 0.85 ? 1.55 : 1.42;
    const dist = Math.max(1.8, (radius / Math.max(0.12, minTan)) * pad);
    const dir = new THREE.Vector3(0.24, 0.28, 0.93).normalize();
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.controls.target.copy(center);
    this.controls.update();
  }

  setBackdrop(kind, webcamActive = false) {
    this.webcamActive = webcamActive;
    if (webcamActive) {
      this.scene.background = null;
      this.renderer.setClearColor(0x000000, 0);
      return;
    }
    const map = {
      paper: 0xf2f2f2,
      ivory: 0xf5f3e6,
      white: 0xffffff,
      slate: 0xd9d9d9,
      ink: 0x111111,
    };
    const hex = map[kind] ?? 0xf2f2f2;
    this.scene.background = new THREE.Color(hex);
    this.renderer.setClearColor(hex, 1);
  }

  setGridVisible(visible) {
    this.grid.visible = Boolean(visible) && !this.webcamActive;
  }

  setLighting({ keyIntensity, autoRotateSpeed, preset }) {
    if (Number.isFinite(keyIntensity)) this.keyLight.intensity = keyIntensity;
    if (Number.isFinite(autoRotateSpeed)) this.autoRotateSpeed = autoRotateSpeed;
    if (preset === 'sunset') {
      this.hemiLight.color.setHex(0xffebd6);
      this.hemiLight.groundColor.setHex(0x8c5a44);
      this.keyLight.color.setHex(0xffb074);
      this.rimLight.color.setHex(0x9b72ff);
      this.rimLight.intensity = 1.65;
    } else if (preset === 'gallery') {
      this.hemiLight.color.setHex(0xf4f7ff);
      this.hemiLight.groundColor.setHex(0x3a3d46);
      this.keyLight.color.setHex(0xffffff);
      this.rimLight.color.setHex(0x66e0ff);
      this.rimLight.intensity = 1.95;
    } else if (preset === 'daylight') {
      this.hemiLight.color.setHex(0xffffff);
      this.hemiLight.groundColor.setHex(0xd8d6ce);
      this.keyLight.color.setHex(0xffffff);
      this.rimLight.color.setHex(0xdff7ff);
      this.rimLight.intensity = 1.1;
    }
  }

  updateTargetCardTexture(canvas) {
    if (this.targetCard.material.map) {
      this.targetCard.material.map.dispose();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.targetCard.material.map = tex;
    this.targetCard.material.needsUpdate = true;

    const aspect = canvas.width / Math.max(1, canvas.height);
    const cardW = aspect >= 1 ? 1.7 : 1.7 * aspect;
    const cardH = aspect >= 1 ? 1.7 / aspect : 1.7;
    this.targetCard.geometry.dispose();
    this.targetCard.geometry = new THREE.PlaneGeometry(cardW, cardH);
  }

  updateSwatchTextures(canvases) {
    for (let i = 0; i < 3; i++) {
      if (this.swatchTextures[i]) {
        this.swatchTextures[i].dispose();
        this.swatchTextures[i] = null;
      }
      if (canvases[i]) {
        const tex = new THREE.CanvasTexture(canvases[i]);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = 4;
        this.swatchTextures[i] = tex;
      }
    }
    this._applyActiveTextureToMaterials(0);
  }

  setAnimatedMedia(media) {
    this.animatedTexture?.dispose();
    this.animatedTexture = null;
    this.animatedMedia = media || null;
    if (media?.element) {
      if (media.kind === 'video') {
        this.animatedTexture = new THREE.VideoTexture(media.element);
      } else {
        media.canvas ||= document.createElement('canvas');
        media.canvas.width = media.element.naturalWidth || 512;
        media.canvas.height = media.element.naturalHeight || 512;
        this.animatedTexture = new THREE.CanvasTexture(media.canvas);
      }
      this.animatedTexture.colorSpace = THREE.SRGBColorSpace;
      this.animatedTexture.wrapS = THREE.RepeatWrapping;
      this.animatedTexture.wrapT = THREE.RepeatWrapping;
      this.animatedTexture.anisotropy = 4;
    }
    this._applyActiveTextureToMaterials(0);
  }

  setLayerTextureAssignments(assignments = {}, visibility = {}) {
    this.layerTextureAssignments = { ...assignments };
    this.layerVisibility = { ...visibility };
    this._applyActiveTextureToMaterials(0);
  }

  _resolveMaterialTexture(mode, elapsedSec) {
    if (mode === 'none') return null;
    if (mode === 'media') return this.animatedTexture;
    if (mode === 'cycle') {
      const interval = Math.max(0.4, this.cycleIntervalSec || 2.5);
      const idx = Math.floor(elapsedSec / interval) % 3;
      return this.swatchTextures[idx] || this.swatchTextures[0];
    }
    const idx = Number(mode.split('-')[1] || 0);
    return this.swatchTextures[idx] || null;
  }

  _applyActiveTextureToMaterials(elapsedSec) {
    for (const layer of this.layers) {
      const mode = this.layerTextureAssignments[layer.id] ?? this.activeTexMode;
      const tex = this._resolveMaterialTexture(mode, elapsedSec);
      layer.mesh.visible = this.layerVisibility[layer.id] !== false;
      for (const mat of layer.materials) {
        if (mat.map !== tex) {
          mat.map = tex;
          mat.needsUpdate = true;
        }
        mat.color.set(tex ? '#ffffff' : `#${layer.colorHex}`);
      }
    }
  }

  rebuildFromSvg(svgText, opts) {
    this.arFrameMap = null;
    // Clean old meshes
    while (this.modelRoot.children.length > 0) {
      const child = this.modelRoot.children[0];
      this.modelRoot.remove(child);
      if (child.geometry) child.geometry.dispose();
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) material?.dispose();
    }
    this.modelMaterials = [];
    this.layers = [];

    if (!svgText || !svgText.includes('<path')) {
      this.stats = { meshes: 0, vertices: 0, triangles: 0 };
      return this.stats;
    }

    const parsed = this.svgLoader.parse(svgText);
    const svgDocument = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const viewBox = (svgDocument.documentElement.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const shapesWithColor = [];
    for (let pathIndex = 0; pathIndex < parsed.paths.length; pathIndex++) {
      const path = parsed.paths[pathIndex];
      const paint = resolveSvgPaint(path.userData?.style);
      if (!paint) continue;
      const shapes = path.toShapes();
      for (let shapeIndex = 0; shapeIndex < shapes.length; shapeIndex++) {
        shapesWithColor.push({ shape: shapes[shapeIndex], pathIndex, shapeIndex, color: paint.color, opacity: paint.opacity });
      }
    }

    if (shapesWithColor.length === 0) {
      this.stats = { meshes: 0, vertices: 0, triangles: 0 };
      return this.stats;
    }

    const depth = Math.max(1, Number(opts.depth) || 18);
    const stepZ = Math.max(0, Number(opts.stepZ) || 0);
    const curveSegments = Math.max(2, Math.min(16, Number(opts.curveSegments) || 8));
    const bevelEnabled = Boolean(opts.bevel);
    const bevelSize = Math.max(0.2, Number(opts.bevelSize) || 1.2);
    const uvScale = Math.max(0.25, Number(opts.uvScale) || 2);
    const roughness = Number(opts.roughness ?? 0.38);
    const metalness = Number(opts.metalness ?? 0.12);
    const clearcoat = Number(opts.clearcoat ?? 0.35);
    const wireframe = Boolean(opts.wireframe);

    this.activeTexMode = opts.texMode || 'none';
    this.layerTextureAssignments = { ...(opts.layerTextureAssignments || {}) };
    this.layerVisibility = { ...(opts.layerVisibility || {}) };

    const plan = planMergedMeshes(shapesWithColor, stepZ, opts.layerMode || 'color');
    const rawGroup = new THREE.Group();
    const geometries = [];

    for (const item of plan) {
      const geo = new THREE.ExtrudeGeometry(item.shapes, {
        depth,
        curveSegments,
        bevelEnabled,
        bevelThickness: bevelEnabled ? bevelSize : 0,
        bevelSize: bevelEnabled ? bevelSize * 0.75 : 0,
        bevelSegments: bevelEnabled ? 2 : 1,
      });
      geo.translate(0, 0, item.zOffset);
      geometries.push({ geo, item });
    }

    // Compute combined bounds in SVG space before normalizing
    const combinedBox = new THREE.Box3();
    for (const { geo } of geometries) {
      geo.computeBoundingBox();
      if (geo.boundingBox) combinedBox.union(geo.boundingBox);
    }
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    combinedBox.getSize(size);
    combinedBox.getCenter(center);
    const maxXY = Math.max(1, size.x, size.y);
    const normScale = 1.35 / maxXY;
    this.arFrameMap = viewBox.length === 4 && viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0
      ? { minX:viewBox[0], minY:viewBox[1], width:viewBox[2], height:viewBox[3], centerX:center.x, centerY:center.y, normScale }
      : null;

    let totalVerts = 0;
    let totalTris = 0;

    for (const { geo, item } of geometries) {
      applyPlanarUvs(geo, combinedBox, uvScale);
      // Flip SVG Y-down to Three Y-up and center around origin
      geo.translate(-center.x, -center.y, -center.z);
      geo.scale(normScale, -normScale, normScale);
      geo.computeVertexNormals();

      const useTint = this.activeTexMode === 'none' ? item.color : new THREE.Color('#ffffff').lerp(item.color, 0.42);
      const mat = new THREE.MeshPhysicalMaterial({
        color: useTint,
        roughness,
        metalness,
        clearcoat,
        clearcoatRoughness: 0.22,
        transparent: item.opacity < 0.99,
        opacity: item.opacity,
        wireframe,
        side: THREE.DoubleSide,
      });
      const sideMat = new THREE.MeshPhysicalMaterial({
        color: useTint,
        roughness,
        metalness,
        clearcoat,
        clearcoatRoughness: 0.22,
        transparent: item.opacity < 0.99,
        opacity: item.opacity,
        wireframe,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, [mat, sideMat]);
      mesh.name = `${item.name.replaceAll(' ', '_')}_${item.colorHex}`;
      mesh.userData.layerId = item.id;
      mesh.visible = this.layerVisibility[item.id] !== false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      rawGroup.add(mesh);
      // Apply the active texture to both face and side materials.
      this.modelMaterials.push(mat, sideMat);
      this.layers.push({ id: item.id, name: item.name, colorHex: item.colorHex, opacity: item.opacity, mesh, materials: [mat, sideMat] });

      const pos = geo.attributes.position;
      totalVerts += pos ? pos.count : 0;
      totalTris += geo.index ? geo.index.count / 3 : (pos ? pos.count / 3 : 0);
    }

    while (rawGroup.children.length > 0) {
      this.modelRoot.add(rawGroup.children[0]);
    }

    this._applyActiveTextureToMaterials(0);
    this.stats = {
      meshes: this.modelRoot.children.length,
      vertices: Math.round(totalVerts),
      triangles: Math.round(totalTris),
    };
    this.fitCamera();
    return this.stats;
  }

  setStageMode(mode, mindOpts = {}) {
    this.mode = mode;
    if (mode === 'mindar') {
      const showCard = mindOpts.showTargetCard !== false;
      this.targetCard.visible = showCard && !this.webcamActive;
      this.grid.visible = false;
      const scale = Number(mindOpts.scale ?? 0.78);
      const floatZ = Number(mindOpts.offsetZ ?? 0.16);
      const pitchDeg = Number(mindOpts.tiltX ?? 0);
      this.cycleIntervalSec = Number(mindOpts.cycleSec ?? 2.5);

      this.targetCard.position.set(0, 0, -0.02);
      this.targetCard.rotation.set(0, 0, 0);

      this.modelRoot.scale.setScalar(scale);
      this.modelRoot.position.set(0, 0, floatZ);
      this.modelRoot.rotation.set(THREE.MathUtils.degToRad(pitchDeg), 0, 0);
      this.rigGroup.rotation.set(-0.22, 0.24, 0);
    } else {
      this.targetCard.visible = false;
      this.modelRoot.scale.setScalar(1);
      this.modelRoot.position.set(0, 0, 0);
      this.modelRoot.rotation.set(0, 0, 0);
      this.rigGroup.rotation.set(0, 0, 0);
    }
    this.fitCamera();
  }

  resetCamera() {
    this.fitCamera();
  }

  async exportGlbArrayBuffer({ neutralRoot = false } = {}) {
    const snapshots = [];
    const rootTransform = neutralRoot ? {
      position: this.modelRoot.position.clone(),
      quaternion: this.modelRoot.quaternion.clone(),
      scale: this.modelRoot.scale.clone(),
    } : null;
    if (this.animatedTexture && this.animatedMedia?.element) {
      const media = this.animatedMedia;
      const source = media.kind === 'video' ? media.element : media.canvas;
      const width = (media.kind === 'video' ? source.videoWidth : source.width) || 512;
      const height = (media.kind === 'video' ? source.videoHeight : source.height) || 512;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(source, 0, 0, width, height);
      const snapshot = new THREE.CanvasTexture(canvas);
      snapshot.colorSpace = THREE.SRGBColorSpace;
      for (const layer of this.layers) {
        if ((this.layerTextureAssignments[layer.id] ?? this.activeTexMode) !== 'media') continue;
        for (const material of layer.materials) {
          snapshots.push({ material, original: material.map });
          material.map = snapshot;
          material.needsUpdate = true;
        }
      }
      snapshots.push({ texture: snapshot });
    }
    if (neutralRoot) {
      this.modelRoot.position.set(0, 0, 0);
      this.modelRoot.quaternion.identity();
      this.modelRoot.scale.set(1, 1, 1);
    }
    try {
      return await new Promise((resolve, reject) => {
      if (this.modelRoot.children.length === 0) {
        reject(new Error('No 3D meshes to export yet.'));
        return;
      }
      this.exporter.parse(
        this.modelRoot,
        (result) => {
          if (result instanceof ArrayBuffer) resolve(result);
          else reject(new Error('GLTFExporter did not return binary GLB output.'));
        },
        (err) => reject(err || new Error('GLB export failed.')),
        { binary: true },
      );
      });
    } finally {
      for (const item of snapshots) {
        if (item.material) {
          item.material.map = item.original;
          item.material.needsUpdate = true;
        } else {
          item.texture.dispose();
        }
      }
      if (rootTransform) {
        this.modelRoot.position.copy(rootTransform.position);
        this.modelRoot.quaternion.copy(rootTransform.quaternion);
        this.modelRoot.scale.copy(rootTransform.scale);
      }
    }
  }

  getArFrameMap() {
    return this.arFrameMap ? { ...this.arFrameMap } : null;
  }

  capturePngDataUrl() {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  _tick() {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(() => this._tick());
    const elapsedSec = (performance.now() - this.clockStart) / 1000;

    if (this.activeTexMode === 'cycle' || Object.values(this.layerTextureAssignments).includes('cycle')) {
      this._applyActiveTextureToMaterials(elapsedSec);
    }
    if (this.animatedMedia?.kind === 'gif' && this.animatedTexture && performance.now() - this.lastGifFrameMs > 40) {
      const { element, canvas } = this.animatedMedia;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(element, 0, 0, canvas.width, canvas.height);
      this.animatedTexture.needsUpdate = true;
      this.lastGifFrameMs = performance.now();
    }

    if (!this.autoRotatePaused && this.autoRotateSpeed > 0) {
      if (this.mode === 'extrude') {
        this.modelRoot.rotation.y += 0.008 * this.autoRotateSpeed;
      } else {
        this.rigGroup.rotation.y = Math.sin(elapsedSec * 0.65 * this.autoRotateSpeed) * 0.34;
      }
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this._onResize);
    this.controls.dispose();
    for (const texture of this.swatchTextures) texture?.dispose();
    this.animatedTexture?.dispose();
    if (this.envRT) this.envRT.dispose();
    this.renderer.dispose();
  }
}
