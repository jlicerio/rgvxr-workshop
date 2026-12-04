/**
 * Arte 101 Guided Build Studio controller.
 * Coordinates Artwork -> Outline Trace -> Texture Swatches -> 3D Extrude -> MindAR Target -> Local Export.
 */
import {
  FALLBACK_BUDGET,
  analyzeMindArTarget,
  buildPreparedArtworkCanvas,
  buildMindArTargetCanvas,
  loadImageFromFile,
  loadImageFromUrl,
  loadPipelineBudget,
  renderArtworkPreview,
  renderMindArFeaturesPreview,
  renderTextureSwatch,
  traceArtworkCanvasToSvg,
} from './pipeline.js';
import { StudioStage3D } from './stage3d.js';
import {
  buildProjectManifest,
  canvasToPngBlob,
  exportLocalZipBundle,
  sanitizeSlug,
  triggerBlobDownload,
  triggerDataUrlDownload,
} from './exporter.js';
import {
  recordStudioCompletion,
  recordStudioStage,
  readStudioHistory,
  STUDIO_STAGES,
} from './studio-history.js';
import { clearArExperiences, saveArExperience, validateMindTarget } from './project-handoff.js';

const STORAGE_KEY = 'rgvxr.arte101.studio.v6';
const STAGE_NAMES = ['Artwork', 'Outline Trace', 'Texture Swatches', 'Extrude 3D', 'MindAR Target', 'Local Export'];
const STAGE_LESSONS = [
  {
    point: 'Bold contrast on flat paper creates clean vector outlines and reliable print targets.',
    tryIt: 'Start with the simple HI! mark. Then import a drawing or photo, or sketch with the draw pad.',
    actionLabel: 'Load simple lettering',
  },
  {
    point: 'Clearing paper edges and capping colors keeps vector paths light for mobile 3D.',
    tryIt: 'Show the outlines now. Then open Panel to compare the palette cap and path count.',
    actionLabel: 'Show the traced outlines',
  },
  {
    point: 'Repeating surface patterns stay crisp at arm length across extruded 3D faces.',
    tryIt: 'Switch to crosshatch now. Then open Panel to change spacing or use colors from your art.',
    actionLabel: 'Try crosshatch',
  },
  {
    point: 'Color layers merge matching shapes. Shape layers keep each traced form independently editable.',
    tryIt: 'Open Textures & Layers. Switch to Individual traced shapes, then assign two shapes different swatches.',
    actionLabel: 'Explore shape layers',
  },
  {
    point: 'MindAR compiles a printed image into a target, then tracks the matching print through the camera.',
    tryIt: 'Send this poster and 3D model to the live camera viewer, then scan the same printed artwork.',
    actionLabel: 'Open this project in AR',
  },
  {
    point: 'The camera viewer compiles the poster and loads the model from this browser profile.',
    tryIt: 'Open your project in AR. Download the assets ZIP when you need a separate copy.',
    actionLabel: 'Open this project in AR',
  },
];

const DEFAULT_SWATCHES = [
  { pattern: 'dots', spacing: 28, size: 42, angle: 15, jitter: 0, seed: 101, fg: '#111111', bg: '#fff700', transparent: false, customImage: null },
  { pattern: 'grid', spacing: 32, size: 32, angle: 0, jitter: 0, seed: 202, fg: '#111111', bg: '#00dba0', transparent: false, customImage: null },
  { pattern: 'rings', spacing: 36, size: 46, angle: 0, jitter: 8, seed: 303, fg: '#ff6b35', bg: '#ffffff', transparent: false, customImage: null },
];

const DEFAULT_SETTINGS = {
  artWidthMm: 150,
  artMarginPct: 6,
  artBrightness: 100,
  artContrast: 100,
  artRotate: '0',
  artShowGuides: true,
  artInvert: false,
  stageBackdrop: 'paper',

  traceColors: 3,
  traceMaxPx: 768,
  traceSimplify: 3,
  traceSpeckle: 96,
  traceBgTol: 45,
  tracePrecision: 2,
  traceClearBg: true,
  traceView: 'fill',

  extDepth: 18,
  extStepZ: 0,
  extCurveSegs: 8,
  extBevel: true,
  extBevelSize: 1.2,
  extTexMode: 'none',
  extLayerMode: 'color',
  extUvScale: 2,
  extRoughness: 0.38,
  extMetalness: 0.12,
  extClearcoat: 0.35,
  extKeyLight: 2.2,
  extLightPreset: 'daylight',
  extAutoRot: 0.35,
  extWireframe: false,
  extGrid: true,

  mindView: 'anchor',
  mindScale: 1,
  mindOffsetZ: 0.16,
  mindTiltX: 0,
  mindCycleSec: 2.5,
  mindShowTargetCard: true,

  expTitle: 'Arte 101 Piece',
  expSlug: 'arte101-mindar-piece',
  expLaunchUrl: '',
  expIncludeSvg: true,
  expIncludeSwatches: true,
};

const dom = {
  viewport: document.getElementById('viewport'),
  stage2d: document.getElementById('stage2d'),
  canvas2d: document.getElementById('canvas2d'),
  stageTrace: document.getElementById('stageTrace'),
  svgStage: document.getElementById('svgStage'),
  stage3dWrap: document.getElementById('stage3dWrap'),
  stage3d: document.getElementById('stage3d'),
  stageWebcam: document.getElementById('stageWebcam'),
  arGuideOverlay: document.getElementById('arGuideOverlay'),
  stageExport: document.getElementById('stageExport'),

  configPanel: document.getElementById('configPanel'),
  btnPanelToggle: document.getElementById('btnPanelToggle'),
  btnClosePanel: document.getElementById('btnClosePanel'),
  btnMenuOpen: document.getElementById('btnMenuOpen'),
  btnMenuClose: document.getElementById('btnMenuClose'),
  toolsModal: document.getElementById('toolsModal'),

  stageAlert: document.getElementById('stageAlert'),
  stageAlertText: document.getElementById('stageAlertText'),
  stageAlertClose: document.getElementById('stageAlertClose'),

  statusStrip: document.getElementById('statusStrip'),
  statusText: document.getElementById('statusText'),
  helpStrip: document.getElementById('helpStrip'),

  fileArtInput: document.getElementById('fileArtInput'),
  fileMindInput: document.getElementById('fileMindInput'),
  fileSwatchInput: document.getElementById('fileSwatchInput'),
  fileAnimatedTextureInput: document.getElementById('fileAnimatedTextureInput'),
  colorLayerAssignments: document.getElementById('colorLayerAssignments'),
  animatedTextureStatus: document.getElementById('animatedTextureStatus'),

  tracePaletteStrip: document.getElementById('tracePaletteStrip'),
  tagArt: document.getElementById('tagArt'),
  tagTrace: document.getElementById('tagTrace'),
  tagTexture: document.getElementById('tagTexture'),
  tagExtrude: document.getElementById('tagExtrude'),
  tagMind: document.getElementById('tagMind'),
  mMeshes: document.getElementById('mMeshes'),
  mVerts: document.getElementById('mVerts'),
  mMindScore: document.getElementById('mMindScore'),
  mMindPts: document.getElementById('mMindPts'),
  mMindContrast: document.getElementById('mMindContrast'),
  mMindBalance: document.getElementById('mMindBalance'),
  mindQualitySummary: document.getElementById('mindQualitySummary'),
  mindCompilerStatus: document.getElementById('mindCompilerStatus'),
  btnToggleWebcam: document.getElementById('btnToggleWebcam'),

  exArt: document.getElementById('exArt'),
  exTrace: document.getElementById('exTrace'),
  exSwatches: document.getElementById('exSwatches'),
  exGlb: document.getElementById('exGlb'),
  exMind: document.getElementById('exMind'),
  exBudget: document.getElementById('exBudget'),

  lessonCard: document.getElementById('lessonCard'),
  lessonKicker: document.getElementById('lessonKicker'),
  lessonDots: document.getElementById('lessonDots'),
  lessonPoint: document.getElementById('lessonPoint'),
  lessonTry: document.getElementById('lessonTry'),
  lessonProg: document.getElementById('lessonProg'),
  btnLessonAction: document.getElementById('btnLessonAction'),
  btnLessonNext: document.getElementById('btnLessonNext'),
  btnLessonToggle: document.getElementById('btnLessonToggle'),
};

const state = {
  stage: 1,
  budget: FALLBACK_BUDGET,
  budgetFromFile: false,
  settings: { ...DEFAULT_SETTINGS },
  swatches: DEFAULT_SWATCHES.map((s) => ({ ...s })),
  activeSwatchSlot: 0,
  swatchCanvases: [document.createElement('canvas'), document.createElement('canvas'), document.createElement('canvas')],
  layerTextureAssignments: {},
  layerVisibility: {},
  animatedMedia: null,

  artworkName: 'arte101-hi-lettering.svg',
  artworkSource: null, // HTMLImageElement or HTMLCanvasElement
  preparedCanvas: null,

  traceInfo: { svg: '', pathCount: 0, colors: [], width: 0, height: 0 },
  mindAnalysis: null,
  mindFile: null, // { name, size, buffer }
  stats3d: { meshes: 0, vertices: 0, triangles: 0 },
  lastGlbBytes: 0,

  stage3d: null,
  webglError: null,
  webcamStream: null,
  drawMode: false,
  drawing: false,
  drawCanvas: null,
  completedStages: new Set(),
  arProjectId: '',
};

let traceTimer = 0;

function showAlert(message, tone = 'error') {
  dom.stageAlert.dataset.tone = tone;
  dom.stageAlertText.textContent = message;
  dom.stageAlert.hidden = false;
}

function hideAlert() {
  dom.stageAlert.hidden = true;
}

function saveSettingsToStorage() {
  try {
    const cleanSwatches = state.swatches.map(({ customImage, ...rest }) => rest);
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      settings: state.settings.extTexMode === 'media' && !state.animatedMedia
        ? { ...state.settings, extTexMode: 'none' }
        : state.settings,
      swatches: cleanSwatches,
      layerTextureAssignments: state.layerTextureAssignments,
      layerVisibility: state.layerVisibility,
    }));
  } catch {
    /* ignore private browsing quota */
  }

}

function restoreSettingsFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.settings) {
      state.settings = { ...state.settings, ...parsed.settings };
    }
    if (parsed && Array.isArray(parsed.swatches) && parsed.swatches.length === 3) {
      state.swatches = parsed.swatches.map((s, idx) => ({ ...DEFAULT_SWATCHES[idx], ...s, customImage: null }));
    }
    state.layerTextureAssignments = Object.fromEntries(Object.entries(parsed?.layerTextureAssignments || {}).map(([id, mode]) => [id, mode === 'media' ? 'none' : mode]));
    state.layerVisibility = { ...(parsed?.layerVisibility || {}) };
    if (state.settings.extTexMode === 'media') state.settings.extTexMode = 'none';
    return true;
  } catch {
    return false;
  }
}

function setMetric(boxEl, valueText, status = 'ok') {
  boxEl.dataset.status = status;
  const mv = boxEl.querySelector('.mv');
  if (mv) mv.textContent = valueText;
}

function syncInputsFromState() {
  const s = state.settings;
  const mapVal = {
    artWidthMm: s.artWidthMm,
    artMarginPct: s.artMarginPct,
    artBrightness: s.artBrightness,
    artContrast: s.artContrast,
    artRotate: s.artRotate,
    stageBackdrop: s.stageBackdrop,
    traceColors: s.traceColors,
    traceMaxPx: s.traceMaxPx,
    traceSimplify: s.traceSimplify,
    traceSpeckle: s.traceSpeckle,
    traceBgTol: s.traceBgTol,
    tracePrecision: s.tracePrecision,
    extDepth: s.extDepth,
    extStepZ: s.extStepZ,
    extCurveSegs: s.extCurveSegs,
    extBevelSize: s.extBevelSize,
    extTexMode: s.extTexMode,
    extLayerMode: s.extLayerMode,
    extUvScale: s.extUvScale,
    extRoughness: s.extRoughness,
    extMetalness: s.extMetalness,
    extClearcoat: s.extClearcoat,
    extKeyLight: s.extKeyLight,
    extAutoRot: s.extAutoRot,
    mindScale: s.mindScale,
    mindOffsetZ: s.mindOffsetZ,
    mindTiltX: s.mindTiltX,
    mindCycleSec: s.mindCycleSec,
    expTitle: s.expTitle,
    expSlug: s.expSlug,
    expLaunchUrl: s.expLaunchUrl,
  };
  for (const [id, val] of Object.entries(mapVal)) {
    const el = document.getElementById(id);
    if (el) el.value = String(val);
  }
  const mapChk = {
    artShowGuides: s.artShowGuides,
    artInvert: s.artInvert,
    traceClearBg: s.traceClearBg,
    extBevel: s.extBevel,
    extWireframe: s.extWireframe,
    extGrid: s.extGrid,
    mindShowTargetCard: s.mindShowTargetCard,
    expIncludeSvg: s.expIncludeSvg,
    expIncludeSwatches: s.expIncludeSwatches,
  };
  for (const [id, val] of Object.entries(mapChk)) {
    const el = document.getElementById(id);
    if (el) el.checked = Boolean(val);
  }
  syncSwatchInputsFromSlot();
  updateValueLabels();
}

function syncSwatchInputsFromSlot() {
  const sw = state.swatches[state.activeSwatchSlot];
  document.getElementById('texPattern').value = sw.pattern;
  document.getElementById('texSpacing').value = String(sw.spacing);
  document.getElementById('texSize').value = String(sw.size);
  document.getElementById('texAngle').value = String(sw.angle);
  document.getElementById('texJitter').value = String(sw.jitter);
  document.getElementById('texSeed').value = String(sw.seed);
  document.getElementById('texFg').value = sw.fg;
  document.getElementById('texBg').value = sw.bg;
  document.getElementById('texTransparent').checked = Boolean(sw.transparent);

  document.querySelectorAll('[data-swatch-slot]').forEach((btn) => {
    const active = Number(btn.dataset.swatchSlot) === state.activeSwatchSlot;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function updateValueLabels() {
  const s = state.settings;
  const sw = state.swatches[state.activeSwatchSlot];
  const labels = {
    valArtWidthMm: `${s.artWidthMm} mm`,
    valArtMarginPct: `${s.artMarginPct}%`,
    valArtBrightness: `${s.artBrightness}%`,
    valArtContrast: `${s.artContrast}%`,
    valTraceColors: String(s.traceColors),
    valTraceMaxPx: `${s.traceMaxPx} px`,
    valTraceSimplify: Number(s.traceSimplify).toFixed(1),
    valTraceSpeckle: String(s.traceSpeckle),
    valTraceBgTol: `${s.traceBgTol}%`,
    valTracePrecision: String(s.tracePrecision),
    valTexSpacing: `${sw.spacing} px`,
    valTexSize: `${sw.size}%`,
    valTexAngle: `${sw.angle}°`,
    valTexJitter: `${sw.jitter}%`,
    valTexSeed: String(sw.seed),
    valExtDepth: String(s.extDepth),
    valExtStepZ: Number(s.extStepZ).toFixed(1),
    valExtCurveSegs: String(s.extCurveSegs),
    valExtBevelSize: Number(s.extBevelSize).toFixed(1),
    valExtUvScale: `${Number(s.extUvScale).toFixed(2)}×`,
    valExtRoughness: Number(s.extRoughness).toFixed(2),
    valExtMetalness: Number(s.extMetalness).toFixed(2),
    valExtClearcoat: Number(s.extClearcoat).toFixed(2),
    valExtKeyLight: Number(s.extKeyLight).toFixed(1),
    valExtAutoRot: Number(s.extAutoRot).toFixed(2),
    valMindScale: `${Number(s.mindScale).toFixed(2)}×`,
    valMindOffsetZ: Number(s.mindOffsetZ).toFixed(2),
    valMindTiltX: `${s.mindTiltX}°`,
    valMindCycleSec: `${Number(s.mindCycleSec).toFixed(1)} s`,
  };
  for (const [id, text] of Object.entries(labels)) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }
}

/* ---- Core Reactive Pipelines ---- */

function ensureStage3D() {
  if (state.stage3d || state.webglError) return state.stage3d;
  try {
    state.stage3d = new StudioStage3D(dom.stage3d);
    state.stage3d.setBackdrop(state.settings.stageBackdrop, Boolean(state.webcamStream));
    state.stage3d.setGridVisible(state.settings.extGrid);
    state.stage3d.setLighting({
      keyIntensity: Number(state.settings.extKeyLight),
      autoRotateSpeed: Number(state.settings.extAutoRot),
      preset: state.settings.extLightPreset || 'daylight',
    });
    state.stage3d.updateSwatchTextures(state.swatchCanvases);
    if (state.animatedMedia) state.stage3d.setAnimatedMedia(state.animatedMedia);
    if (state.preparedCanvas) {
      state.stage3d.updateTargetCardTexture(state.preparedCanvas);
    }
    return state.stage3d;
  } catch (err) {
    state.webglError = err?.message || 'WebGL is unavailable in this browser.';
    showAlert(`3D WebGL stage unavailable: ${state.webglError}`);
    return null;
  }
}

function rebuildPreparedArtwork() {
  if (!state.artworkSource) return;
  state.preparedCanvas = buildPreparedArtworkCanvas(state.artworkSource, {
    rotate: state.settings.artRotate,
    brightness: state.settings.artBrightness,
    contrast: state.settings.artContrast,
    invert: state.settings.artInvert,
  });
  dom.tagArt.textContent = `${state.preparedCanvas.width}×${state.preparedCanvas.height}`;
  state.mindAnalysis = analyzeMindArTarget(state.preparedCanvas);
  updateMindMetricsUi();
  if (state.stage3d) {
    state.stage3d.updateTargetCardTexture(state.preparedCanvas);
  }
}

function runTraceNow() {
  if (!state.preparedCanvas) return false;
  try {
    state.traceInfo = traceArtworkCanvasToSvg(state.preparedCanvas, {
      colors: state.settings.traceColors,
      maxPx: state.settings.traceMaxPx,
      simplify: state.settings.traceSimplify,
      speckle: state.settings.traceSpeckle,
      bgTolerance: state.settings.traceBgTol,
      precision: state.settings.tracePrecision,
      clearBg: state.settings.traceClearBg,
    });
  } catch (err) {
    showAlert(`Trace error: ${err.message}`);
    return false;
  }

  dom.svgStage.innerHTML = state.traceInfo.svg || '';
  dom.svgStage.dataset.view = state.settings.traceView || 'fill';

  const overPaths = state.traceInfo.pathCount > state.budget.max_paths;
  dom.tagTrace.textContent = `${state.traceInfo.pathCount} paths`;
  dom.tagTrace.className = overPaths ? 'tag warn' : 'tag live';

  dom.tracePaletteStrip.replaceChildren();
  for (const hex of state.traceInfo.colors) {
    const chip = document.createElement('span');
    chip.className = 'swatch-chip';
    chip.innerHTML = `<i style="background:${hex}"></i>${hex}`;
    dom.tracePaletteStrip.appendChild(chip);
  }

  rebuildExtrusion();
  refreshExportSummary();
  renderActiveStage();
  if (state.stage === 2 && state.traceInfo.pathCount > 0) completeLessonActivity(2);
  return true;
}

function scheduleTrace() {
  clearTimeout(traceTimer);
  traceTimer = setTimeout(runTraceNow, 110);
}

function rebuildAllSwatches() {
  for (let i = 0; i < 3; i++) {
    renderTextureSwatch(state.swatchCanvases[i], state.swatches[i], 512);
  }
  dom.tagTexture.textContent = `Slot ${state.activeSwatchSlot + 1}`;
  if (state.stage3d) {
    state.stage3d.updateSwatchTextures(state.swatchCanvases);
  }
  if (state.stage === 3) {
    renderActiveStage();
  }
}

function rebuildExtrusion() {
  const s3d = ensureStage3D();
  if (!s3d) return;
  const s = state.settings;
  state.stats3d = s3d.rebuildFromSvg(state.traceInfo.svg, {
    depth: s.extDepth,
    stepZ: s.extStepZ,
    curveSegments: s.extCurveSegs,
    bevel: s.extBevel,
    bevelSize: s.extBevelSize,
    texMode: s.extTexMode,
    layerMode: s.extLayerMode,
    layerTextureAssignments: state.layerTextureAssignments,
    layerVisibility: state.layerVisibility,
    uvScale: s.extUvScale,
    roughness: s.extRoughness,
    metalness: s.extMetalness,
    clearcoat: s.extClearcoat,
    wireframe: s.extWireframe,
  });
  syncColorLayerControls();

  const overMeshes = state.stats3d.meshes > state.budget.max_meshes;
  const overVerts = state.stats3d.vertices > state.budget.max_vertices;
  setMetric(dom.mMeshes, `${state.stats3d.meshes} / ${state.budget.max_meshes}`, overMeshes ? 'warn' : 'ok');
  setMetric(dom.mVerts, `${state.stats3d.vertices.toLocaleString()}`, overVerts ? 'warn' : 'ok');
  dom.tagExtrude.textContent = `${state.stats3d.vertices.toLocaleString()} v`;
  dom.tagExtrude.className = overMeshes || overVerts ? 'tag warn' : 'tag live';

  if (state.stage === 5) {
    s3d.setStageMode('mindar', {
      scale: s.mindScale,
      offsetZ: s.mindOffsetZ,
      tiltX: s.mindTiltX,
      cycleSec: s.mindCycleSec,
      showTargetCard: s.mindShowTargetCard,
    });
  } else {
    s3d.setStageMode('extrude');
    s3d.setGridVisible(s.extGrid);
  }

  refreshExportSummary();
  updateStatusBar();
}

function syncColorLayerControls() {
  const list = dom.colorLayerAssignments;
  if (!list) return;
  const allMediaOption = document.querySelector('#extTexMode option[value="media"]');
  if (allMediaOption) allMediaOption.disabled = !state.animatedMedia;
  list.replaceChildren();
  const layers = state.stage3d?.layers || [];
  if (!layers.length) {
    const note = document.createElement('p');
    note.className = 'cfg-note';
    note.textContent = 'Run the trace to create layers.';
    list.appendChild(note);
    return;
  }
  layers.forEach((layer, index) => {
    const row = document.createElement('div');
    row.className = 'color-layer-row';
    row.dataset.layerId = layer.id;
    const head = document.createElement('div');
    head.className = 'color-layer-head';
    const swatch = document.createElement('span');
    swatch.className = 'color-layer-chip';
    swatch.style.backgroundColor = `#${layer.colorHex}`;
    swatch.setAttribute('aria-hidden', 'true');
    const title = document.createElement('strong');
    title.textContent = `${layer.name || `Layer ${index + 1}`} · #${layer.colorHex}`;
    const showLabel = document.createElement('label');
    showLabel.className = 'color-layer-visible';
    const visible = document.createElement('input');
    visible.type = 'checkbox';
    visible.checked = state.layerVisibility[layer.id] !== false;
    visible.setAttribute('aria-label', `Show layer ${index + 1}`);
    showLabel.append(visible, document.createTextNode('Show'));
    head.append(swatch, title, showLabel);
    const select = document.createElement('select');
    select.setAttribute('aria-label', `Texture for ${layer.name || `layer ${index + 1}`}, color #${layer.colorHex}`);
    const choices = [
      ['none', 'Original fill'],
      ['swatch-0', 'Swatch 1'],
      ['swatch-1', 'Swatch 2'],
      ['swatch-2', 'Swatch 3'],
      ['cycle', 'Cycle swatches'],
      ['media', 'Video or GIF'],
    ];
    for (const [value, label] of choices) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.disabled = value === 'media' && !state.animatedMedia;
      select.appendChild(option);
    }
    select.value = state.layerTextureAssignments[layer.id] ?? state.settings.extTexMode;
    visible.addEventListener('change', () => {
      state.layerVisibility[layer.id] = visible.checked;
      saveSettingsToStorage();
      rebuildExtrusion();
    });
    select.addEventListener('change', () => {
      state.layerTextureAssignments[layer.id] = select.value;
      saveSettingsToStorage();
      rebuildExtrusion();
      if (state.stage === 3) completeLessonActivity(3);
    });
    row.append(head, select);
    list.appendChild(row);
  });
}

function updateMindMetricsUi() {
  const a = state.mindAnalysis;
  if (!a) return;
  const scoreTone = a.score >= 70 ? 'ok' : a.score >= 45 ? 'warn' : 'error';
  setMetric(dom.mMindScore, `${a.score}/100 (${a.grade})`, scoreTone);
  setMetric(dom.mMindPts, `${a.keypointCount} pts`, a.keypointCount >= 35 ? 'ok' : 'warn');
  setMetric(dom.mMindContrast, `${a.contrastPct}%`, a.contrastPct >= 35 ? 'ok' : 'warn');
  setMetric(dom.mMindBalance, `${a.balancePct}%`, a.balancePct >= 25 ? 'ok' : 'warn');
  dom.tagMind.textContent = state.mindFile ? '.mind attached' : 'Compile in viewer';
  dom.tagMind.className = state.mindFile ? 'tag live' : 'tag warn';

  dom.mindQualitySummary.textContent =
    a.warnings.length > 0
      ? `Local artwork heuristic (not MindAR compiler output): ${a.warnings.join(' ')}`
      : 'Local artwork heuristic (not MindAR compiler output): strong estimated corner density and quadrant contrast.';
}

function refreshExportSummary() {
  const artW = state.preparedCanvas?.width || 0;
  const artH = state.preparedCanvas?.height || 0;
  dom.exArt.textContent = `${state.artworkName} (${artW}×${artH} px)`;
  dom.exTrace.textContent = `${state.traceInfo.pathCount} paths · ${state.traceInfo.colors.length || 'SVG'} colors`;
  dom.exSwatches.textContent = state.settings.expIncludeSwatches
    ? `3 procedural PNG swatches${state.animatedMedia ? ' + animated source media' : ''}`
    : state.animatedMedia ? 'Animated source media' : 'Excluded';
  dom.exGlb.textContent = `${state.stats3d.meshes} meshes · ${state.stats3d.vertices.toLocaleString()} verts`;
  dom.exMind.textContent = state.mindFile
    ? `Attached: ${state.mindFile.name} (${(state.mindFile.size / 1024).toFixed(1)} KB)`
    : 'Compile the sample poster in the live MindAR viewer.';

  const issues = [];
  if (state.traceInfo.pathCount > state.budget.max_paths) issues.push('paths');
  if (state.stats3d.meshes > state.budget.max_meshes) issues.push('meshes');
  if (state.stats3d.vertices > state.budget.max_vertices) issues.push('vertices');
  dom.exBudget.textContent =
    issues.length === 0
      ? `Pass (${state.budgetFromFile ? 'pipeline-budget.json' : 'fallback defaults'})`
      : `Over budget: ${issues.join(', ')}`;
}

function updateStatusBar() {
  const num = String(state.stage).padStart(2, '0');
  const name = STAGE_NAMES[state.stage - 1].toUpperCase();
  const over =
    state.traceInfo.pathCount > state.budget.max_paths ||
    state.stats3d.meshes > state.budget.max_meshes ||
    state.stats3d.vertices > state.budget.max_vertices;

  let detail = '';
  if (state.stage === 1) {
    detail = `${state.preparedCanvas?.width || 0}×${state.preparedCanvas?.height || 0} PX · ${state.settings.artWidthMm}MM`;
  } else if (state.stage === 2) {
    detail = `${state.traceInfo.pathCount} PATHS · ${state.settings.traceColors} COLORS`;
  } else if (state.stage === 3) {
    const sw = state.swatches[state.activeSwatchSlot];
    detail = `SWATCH ${state.activeSwatchSlot + 1} · ${sw.pattern.toUpperCase()} · SEED ${sw.seed}`;
  } else if (state.stage === 4) {
    detail = `${state.stats3d.meshes} MESHES · ${state.stats3d.vertices.toLocaleString()} VERTS`;
  } else if (state.stage === 5) {
    const score = state.mindAnalysis ? `EST ${state.mindAnalysis.score}/100` : '—';
    detail = `MINDAR ONLY · ${score}${state.mindFile ? ' · .MIND ATTACHED' : ' · PREVIEW SIM · LIVE TEST AVAILABLE'}`;
  } else {
    detail = `OFFLINE ZIP · MINDAR IMAGE ONLY`;
  }

  dom.statusStrip.dataset.state = state.webglError ? 'error' : over ? 'warn' : 'ok';
  dom.statusText.textContent = `${num} / 06 · ${name} · ${detail}`;

  const helpByStage = {
    1: 'DROP PNG/JPG/SVG TO IMPORT · [←/→] STEP · [S] PANEL · [M] MENU',
    2: 'ADJUST TRACE CAP IN PANEL · [←/→] STEP · [S] PANEL · [M] MENU',
    3: 'SWITCH SWATCH 1–3 IN PANEL · [←/→] STEP · [S] PANEL · [M] MENU',
    4: 'DRAG TO ORBIT · SCROLL TO ZOOM · [SPACE] ROTATE · [S] PANEL',
    5: 'DRAG TO ORBIT TARGET · MINDAR ONLY · [S] PANEL · [M] MENU',
    6: 'LOCAL DOWNLOAD ONLY · NO EXTERNAL PUBLISH · [S] PANEL · [M] MENU',
  };
  dom.helpStrip.textContent = helpByStage[state.stage];
}

function renderActiveStage() {
  const stage = state.stage;
  dom.stage2d.hidden = true;
  dom.stageTrace.hidden = true;
  dom.stage3dWrap.hidden = true;
  dom.stageExport.hidden = true;
  dom.arGuideOverlay.hidden = true;

  if (stage !== 5 && state.webcamStream) {
    stopWebcam();
  }

  if (stage === 1) {
    dom.stage2d.hidden = false;
    dom.canvas2d.classList.toggle('is-drawing', state.drawMode);
    if (state.preparedCanvas) {
      renderArtworkPreview(dom.canvas2d, state.preparedCanvas, {
        showGuides: state.settings.artShowGuides && !state.drawMode,
        marginPct: state.settings.artMarginPct,
        widthMm: state.settings.artWidthMm,
      });
    }
  } else {
    dom.canvas2d.classList.remove('is-drawing');
  }
  if (stage === 2) {
    dom.stageTrace.hidden = false;
    dom.svgStage.dataset.view = state.settings.traceView || 'fill';
  } else if (stage === 3) {
    dom.stage2d.hidden = false;
    const swCanvas = state.swatchCanvases[state.activeSwatchSlot];
    // Tile 2x2 preview on stage2d so students inspect seamless repeat directly
    const size = 768;
    dom.canvas2d.width = size;
    dom.canvas2d.height = size;
    const ctx = dom.canvas2d.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    const tile = size / 2;
    for (let y = 0; y < 2; y++) {
      for (let x = 0; x < 2; x++) {
        ctx.drawImage(swCanvas, x * tile, y * tile, tile, tile);
      }
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(tile, 0);
    ctx.lineTo(tile, size);
    ctx.moveTo(0, tile);
    ctx.lineTo(size, tile);
    ctx.stroke();
  } else if (stage === 4) {
    dom.stage3dWrap.hidden = false;
    const s3d = ensureStage3D();
    if (s3d) {
      s3d.setStageMode('extrude');
      s3d.setGridVisible(state.settings.extGrid);
      s3d.setBackdrop(state.settings.stageBackdrop, false);
      s3d.resize();
    }
  } else if (stage === 5) {
    if (state.settings.mindView === 'features') {
      dom.stage2d.hidden = false;
      if (state.preparedCanvas && state.mindAnalysis) {
        renderMindArFeaturesPreview(dom.canvas2d, state.preparedCanvas, state.mindAnalysis);
      }
    } else {
      dom.stage3dWrap.hidden = false;
      dom.arGuideOverlay.hidden = !state.webcamStream;
      const s3d = ensureStage3D();
      if (s3d) {
        s3d.setBackdrop(state.settings.stageBackdrop, Boolean(state.webcamStream));
        s3d.setStageMode('mindar', {
          scale: state.settings.mindScale,
          offsetZ: state.settings.mindOffsetZ,
          tiltX: state.settings.mindTiltX,
          cycleSec: state.settings.mindCycleSec,
          showTargetCard: state.settings.mindShowTargetCard,
        });
        s3d.resize();
      }
    }
  } else if (stage === 6) {
    dom.stageExport.hidden = false;
    refreshExportSummary();
  }

  updateStatusBar();
}

function updateLessonCard() {
  const idx = Math.max(0, Math.min(STAGE_LESSONS.length - 1, state.stage - 1));
  const lesson = STAGE_LESSONS[idx];
  const stageInfo = STUDIO_STAGES[idx];
  dom.lessonKicker.textContent = `STEP ${String(state.stage).padStart(2, '0')} · ${stageInfo.title.toUpperCase()}`;
  dom.lessonPoint.textContent = lesson.point;
  dom.lessonTry.textContent = lesson.tryIt;
  const repeatable = state.stage === 5 || state.stage === 6;
  dom.btnLessonAction.textContent = state.completedStages.has(state.stage) && !repeatable ? 'Activity complete ✓' : lesson.actionLabel;
  dom.btnLessonAction.disabled = state.completedStages.has(state.stage) && !repeatable;
  const nextStage = state.stage >= STUDIO_STAGES.length ? STUDIO_STAGES[0] : STUDIO_STAGES[state.stage];
  dom.btnLessonNext.textContent = state.stage >= STUDIO_STAGES.length
    ? `Back to 01 ${nextStage.title} ↺`
    : `Next: ${String(nextStage.id).padStart(2, '0')} ${nextStage.title} →`;
  dom.lessonProg.textContent = `${state.completedStages.size}/${STAGE_LESSONS.length} DONE`;

  dom.lessonDots.replaceChildren();
  for (let i = 1; i <= STAGE_LESSONS.length; i++) {
    const dot = document.createElement('span');
    dot.className = 'lesson-dot';
    dot.setAttribute('aria-label', `Step ${i}: ${state.completedStages.has(i) ? 'activity complete' : 'activity incomplete'}`);
    if (i === state.stage) dot.classList.add('current');
    if (state.completedStages.has(i)) dot.classList.add('done');
    dom.lessonDots.appendChild(dot);
  }
}

function completeLessonActivity(stage) {
  if (state.completedStages.has(stage)) return;
  state.completedStages.add(stage);
  recordStudioCompletion(stage);
  updateLessonCard();
}

function runLessonActivity() {
  switch (state.stage) {
    case 1:
      document.querySelector('[data-sample="lettering"]')?.click();
      break;
    case 2:
      document.querySelector('[data-trace-view="wireframe"]')?.click();
      break;
    case 3: {
      const pattern = document.getElementById('texPattern');
      pattern.value = 'crosshatch';
      pattern.dispatchEvent(new Event('input', { bubbles: true }));
      break;
    }
    case 4: {
      const depth = document.getElementById('extDepth');
      depth.value = String(Math.min(Number(depth.max), Number(depth.value) + 12));
      depth.dispatchEvent(new Event('input', { bubbles: true }));
      break;
    }
    case 5:
    case 6:
      openProjectInAr();
      break;
  }
}

function openProjectInAr() {
  const buttons = [dom.btnLessonAction, document.getElementById('btnOpenArFromPanel')];
  const viewerWindow = window.open('about:blank', '_blank');
  if (!viewerWindow) {
    showAlert('Allow a new tab for this AR project, then try again.');
    return;
  }
  viewerWindow.document.title = 'Preparing your AR project';
  viewerWindow.document.body.textContent = 'Preparing your artwork, model, and textures…';
  const wasInert = document.body.inert;
  document.body.inert = true;
  document.body.setAttribute('aria-busy', 'true');
  buttons.forEach((button) => { if (button) button.disabled = true; });
  (async () => {
    try {
      clearTimeout(traceTimer);
      if (!runTraceNow() || !state.traceInfo.svg) throw new Error('Trace the poster before opening AR.');
      const s3d = ensureStage3D();
      if (!s3d || state.stats3d.meshes === 0) throw new Error('Create the 3D extrusion before opening AR.');
      if (!s3d.layers?.some((layer) => layer.mesh.visible)) {
        throw new Error('Show at least one artwork layer before opening AR.');
      }
      const arFrameMap = s3d.getArFrameMap();
      if (!arFrameMap) throw new Error('The traced outline has no valid poster frame. Trace the artwork again.');
      if (state.stats3d.meshes > state.budget.max_meshes || state.stats3d.vertices > state.budget.max_vertices) {
        throw new Error('The 3D model exceeds the mesh or vertex budget. Reduce trace detail before opening AR.');
      }
      const [artwork, swatches] = await Promise.all([
        canvasToPngBlob(buildMindArTargetCanvas(state.preparedCanvas)),
        Promise.all(state.swatchCanvases.map(canvasToPngBlob)),
      ]);
      const projectLimit = state.budget.max_ar_project_mb * 1024 * 1024;
      const projectedBaseBytes = artwork.size + swatches.reduce((sum, blob) => sum + blob.size, 0)
        + new TextEncoder().encode(state.traceInfo.svg).byteLength
        + (state.mindFile?.size || 0)
        + (state.animatedMedia?.file?.size || 0)
        + (state.stats3d.meshes > 0 ? state.budget.max_glb_mb * 1024 * 1024 : 0)
        + 64 * 1024;
      if (projectedBaseBytes > projectLimit) {
        throw new Error(`The artwork, textures, and media need ${state.budget.max_ar_project_mb} MB or less before model export. Reduce media size.`);
      }
      const glbBuffer = state.stats3d.meshes > 0
        ? await s3d.exportGlbArrayBuffer({ neutralRoot: true })
        : new ArrayBuffer(0);
      if (glbBuffer.byteLength > state.budget.max_glb_mb * 1024 * 1024) {
        throw new Error(`The 3D model exceeds the ${state.budget.max_glb_mb} MB browser handoff limit.`);
      }
      const effectiveLayerTextureAssignments = Object.fromEntries(
        (s3d.layers || []).map((layer) => [layer.id, state.layerTextureAssignments[layer.id] ?? state.settings.extTexMode]),
      );
      const id = await saveArExperience({
        title: String(state.settings.expTitle || 'ARTE 101 project').slice(0, 80),
        artwork,
        tracedSvg: state.traceInfo.svg,
        model: new Blob([glbBuffer], { type: 'model/gltf-binary' }),
        mindTarget: state.mindFile?.buffer || null,
        mindTargetName: state.mindFile?.name || '',
        swatches,
        animatedMedia: state.animatedMedia?.file || null,
        layerTextureAssignments: effectiveLayerTextureAssignments,
        settings: { ...state.settings },
        printWidthMm: Number(state.settings.artWidthMm),
        arFrameMap,
      }, state.budget.max_ar_project_mb * 1024 * 1024, state.budget.max_ar_storage_mb * 1024 * 1024, state.arProjectId);
      state.arProjectId = id;
      saveSettingsToStorage();
      const url = new URL('./live-ar.html', location.href);
      url.searchParams.set('project', id);
      document.getElementById('expLaunchUrl').value = url.href;
      refreshExportSummary();
      completeLessonActivity(state.stage);
      viewerWindow.location.replace(url.href);
    } catch (error) {
      viewerWindow.close();
      showAlert(error.message || 'Could not prepare this project for AR.');
    } finally {
      document.body.inert = wasInert;
      document.body.removeAttribute('aria-busy');
      buttons.forEach((button) => { if (button) button.disabled = false; });
    }
  })();
}

function setStage(nextStage) {
  state.stage = Math.max(1, Math.min(6, Number(nextStage) || 1));
  recordStudioStage(state.stage);
  document.getElementById('btnQuickZip').classList.toggle('accent', state.stage === 6);
  document.querySelectorAll('[data-stage]').forEach((btn) => {
    const active = Number(btn.dataset.stage) === state.stage;
    btn.setAttribute('aria-current', active ? 'step' : 'false');
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.cfg-group').forEach((g) => {
    g.open = Number(g.dataset.group) === state.stage;
  });
  history.replaceState(null, '', `#stage-${state.stage}`);
  updateLessonCard();
  renderActiveStage();
}

function setPanelOpen(open) {
  dom.configPanel.hidden = !open;
  dom.viewport.dataset.panelOpen = String(open);
  dom.btnPanelToggle.setAttribute('aria-expanded', String(open));
  if (state.stage3d) {
    requestAnimationFrame(() => state.stage3d.resize());
  }
}

function setMenuOpen(open) {
  dom.toolsModal.hidden = !open;
  dom.btnMenuOpen.setAttribute('aria-expanded', String(open));
  if (open) {
    dom.toolsModal.querySelector('a')?.focus();
  }
}

/* ---- Artwork & Sample Import ---- */

function resetDrawPad() {
  state.drawCanvas = null;
  state.drawMode = false;
  const drawButton = document.getElementById('btnDrawMode');
  const clearButton = document.getElementById('btnClearDraw');
  if (drawButton) {
    drawButton.setAttribute('aria-pressed', 'false');
    drawButton.classList.remove('active');
    drawButton.textContent = 'Draw Pad: Off';
  }
  if (clearButton) clearButton.disabled = true;
}

async function loadSample(kind, markActivity = true) {
  hideAlert();
  document.querySelectorAll('[data-sample]').forEach((b) => {
    b.classList.toggle('active', b.dataset.sample === kind);
  });
  try {
    const artworkSource = await loadImageFromUrl('./assets/arte101-hi-lettering.svg');
    resetDrawPad();
    state.artworkSource = artworkSource;
    state.artworkName = 'arte101-hi-lettering.svg';
    if (markActivity) {
      state.arProjectId = '';
      state.layerTextureAssignments = {};
      state.layerVisibility = {};
    }
    rebuildPreparedArtwork();
    runTraceNow();
    if (markActivity && state.stage === 1) completeLessonActivity(1);
  } catch (err) {
    showAlert(err.message);
  }
}

async function handleArtworkFile(file) {
  if (!file) return;
  hideAlert();
  const name = file.name || 'artwork';
  if (name.toLowerCase().endsWith('.mind')) {
    await handleMindFile(file);
    return;
  }
  const maxProjectBytes = state.budget.max_ar_project_mb * 1024 * 1024;
  if (file.size > maxProjectBytes) {
    showAlert(`Choose artwork smaller than ${state.budget.max_ar_project_mb} MB.`);
    return;
  }
  try {
    let artworkSource;
    if (file.type === 'image/svg+xml' || name.toLowerCase().endsWith('.svg')) {
      const svgText = await file.text();
      if (!svgText.includes('<svg')) throw new Error('File does not contain valid SVG markup.');
      const svgBlob = new Blob([svgText], { type: 'image/svg+xml' });
      artworkSource = await loadImageFromFile(new File([svgBlob], name, { type: 'image/svg+xml' }), {
        maxBytes: state.budget.max_ar_project_mb,
        maxEdge: state.budget.max_image_edge_px,
        maxPixels: state.budget.max_image_pixels,
      });
    } else {
      artworkSource = await loadImageFromFile(file, {
        maxBytes: state.budget.max_ar_project_mb,
        maxEdge: state.budget.max_image_edge_px,
        maxPixels: state.budget.max_image_pixels,
      });
    }
    resetDrawPad();
    state.artworkSource = artworkSource;
    state.artworkName = name;
    state.arProjectId = '';
    state.layerTextureAssignments = {};
    state.layerVisibility = {};
    document.querySelectorAll('[data-sample]').forEach((b) => b.classList.remove('active'));
    rebuildPreparedArtwork();
    runTraceNow();
    if (state.stage === 1) completeLessonActivity(1);
  } catch (err) {
    showAlert(err.message || 'Could not import artwork file.');
  }
}

async function handleMindFile(file) {
  if (!file) return;
  try {
    const maxTargetBytes = state.budget.max_ar_project_mb * 1024 * 1024;
    if (file.size > maxTargetBytes) {
      throw new Error(`Choose a .mind target smaller than ${state.budget.max_ar_project_mb} MB.`);
    }
    const buffer = await file.arrayBuffer();
    if (buffer.byteLength === 0) throw new Error('The selected .mind file is empty.');
    validateMindTarget(buffer);
    state.mindFile = { name: file.name, size: buffer.byteLength, buffer };
    const label = document.createElement('strong');
    label.textContent = 'Attached target: ';
    const filename = document.createElement('code');
    filename.textContent = file.name;
    dom.mindCompilerStatus.replaceChildren(
      label,
      filename,
      document.createTextNode(` (${(buffer.byteLength / 1024).toFixed(1)} KB). Ready to package in local ZIP.`),
    );
    refreshExportSummary();
    updateStatusBar();
    showAlert(`Attached MindAR target ${file.name} (${(buffer.byteLength / 1024).toFixed(1)} KB).`, 'info');
    if (state.stage === 5) completeLessonActivity(5);
  } catch (err) {
    showAlert(err.message);
  }
}

async function toggleWebcam() {
  if (state.webcamStream) {
    stopWebcam();
    renderActiveStage();
    return;
  }
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    showAlert('Camera API unavailable here. Serve over localhost or HTTPS.');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    state.webcamStream = stream;
    dom.stageWebcam.srcObject = stream;
    dom.stageWebcam.hidden = false;
    await dom.stageWebcam.play().catch(() => {});
    dom.btnToggleWebcam.classList.add('active');
    dom.btnToggleWebcam.textContent = 'Stop Webcam';
    state.settings.mindView = 'anchor';
    renderActiveStage();
  } catch (err) {
    showAlert(`Webcam preview unavailable: ${err.message || 'permission denied'}`);
  }
}

function stopWebcam() {
  if (state.webcamStream) {
    for (const t of state.webcamStream.getTracks()) t.stop();
    state.webcamStream = null;
  }
  dom.stageWebcam.srcObject = null;
  dom.stageWebcam.hidden = true;
  dom.btnToggleWebcam.classList.remove('active');
  dom.btnToggleWebcam.textContent = 'Camera Backdrop · no tracking';
}

/* ---- Local Export Handlers ---- */

async function doExportPng() {
  const slug = sanitizeSlug(state.settings.expSlug);
  if ((state.stage === 4 || (state.stage === 5 && state.settings.mindView === 'anchor')) && state.stage3d) {
    triggerDataUrlDownload(state.stage3d.capturePngDataUrl(), `${slug}-3d.png`);
    return;
  }
  if (state.stage === 2 && state.traceInfo.svg) {
    const blob = new Blob([state.traceInfo.svg], { type: 'image/svg+xml' });
    triggerBlobDownload(blob, `${slug}-traced.svg`);
    return;
  }
  if (!dom.stage2d.hidden) {
    const blob = await canvasToPngBlob(dom.canvas2d);
    triggerBlobDownload(blob, `${slug}-stage-${state.stage}.png`);
    return;
  }
  if (state.preparedCanvas) {
    const blob = await canvasToPngBlob(state.preparedCanvas);
    triggerBlobDownload(blob, `${slug}-artwork.png`);
  }
}

function assertModelBudget() {
  if (state.stats3d.meshes > state.budget.max_meshes || state.stats3d.vertices > state.budget.max_vertices) {
    throw new Error('The 3D model exceeds the mesh or vertex budget. Reduce trace detail before export.');
  }
}

async function doExportGlb() {
  const s3d = ensureStage3D();
  if (!s3d) return null;
  try {
    assertModelBudget();
    const buffer = await s3d.exportGlbArrayBuffer();
    state.lastGlbBytes = buffer.byteLength;
    const mb = buffer.byteLength / (1024 * 1024);
    if (mb > state.budget.max_glb_mb) {
      throw new Error(`The GLB exceeds the ${state.budget.max_glb_mb} MB budget. Reduce curve segments or depth.`);
    }
    const slug = sanitizeSlug(state.settings.expSlug);
    triggerBlobDownload(new Blob([buffer], { type: 'model/gltf-binary' }), `${slug}.glb`);
    showAlert(`Exported ${slug}.glb (${(buffer.byteLength / 1024).toFixed(1)} KB). Animated maps use one frame in GLB.`, 'info');
    return buffer;
  } catch (err) {
    showAlert(err.message);
    return null;
  }
}

async function doExportZip() {
  const s3d = ensureStage3D();
  let glbBuffer = null;
  try {
    if (s3d && state.stats3d.meshes > 0) {
      assertModelBudget();
      glbBuffer = await s3d.exportGlbArrayBuffer();
      state.lastGlbBytes = glbBuffer.byteLength;
      if (glbBuffer.byteLength > state.budget.max_glb_mb * 1024 * 1024) {
        throw new Error(`The GLB exceeds the ${state.budget.max_glb_mb} MB budget. Reduce curve segments or depth.`);
      }
    }
    const res = await exportLocalZipBundle({
      preparedCanvas: state.preparedCanvas,
      swatchCanvases: state.swatchCanvases,
      tracedSvg: state.traceInfo.svg,
      glbBuffer,
      mindFile: state.mindFile,
      settings: state.settings,
      budget: state.budget,
      traceInfo: state.traceInfo,
      stats3d: state.stats3d,
      mindAnalysis: state.mindAnalysis,
      animatedMedia: state.animatedMedia,
      layerTextureAssignments: state.layerTextureAssignments,
      layerVisibility: state.layerVisibility,
      layers: state.stage3d?.layers || [],
    });
    showAlert(`Downloaded ${res.filename} (${(res.bytes / 1024).toFixed(1)} KB — assets bundle only; animated source is included). Compile tracking in the live viewer.`, 'info');
    if (state.stage === 6) completeLessonActivity(6);
  } catch (err) {
    showAlert(`Local ZIP export failed: ${err.message}`);
  }
}

/* ---- Wiring Controls ---- */

function bindControls() {
  // Freehand Draw Pad on Stage 01
  const btnDrawMode = document.getElementById('btnDrawMode');
  const btnClearDraw = document.getElementById('btnClearDraw');

  function initDrawSurface() {
    if (state.drawCanvas && state.artworkSource === state.drawCanvas) return;
    state.drawCanvas = document.createElement('canvas');
    state.drawCanvas.width = 768;
    state.drawCanvas.height = 768;
    const ctx = state.drawCanvas.getContext('2d');
    ctx.fillStyle = '#f4f3ee';
    ctx.fillRect(0, 0, 768, 768);
    if (state.artworkSource) {
      const w = state.artworkSource.naturalWidth || state.artworkSource.width || 768;
      const h = state.artworkSource.naturalHeight || state.artworkSource.height || 768;
      const scale = Math.min(768 / w, 768 / h);
      ctx.drawImage(state.artworkSource, (768 - w * scale) / 2, (768 - h * scale) / 2, w * scale, h * scale);
    }
    state.artworkSource = state.drawCanvas;
      state.artworkName = 'freehand-sketch.png';
  }

  btnDrawMode.addEventListener('click', () => {
    state.drawMode = !state.drawMode;
    btnDrawMode.setAttribute('aria-pressed', String(state.drawMode));
    btnDrawMode.classList.toggle('active', state.drawMode);
    btnDrawMode.textContent = state.drawMode ? 'Draw Pad: ON' : 'Draw Pad: Off';
    btnClearDraw.disabled = !state.drawMode;
    if (state.drawMode) {
      const isNewDrawCanvas = !state.drawCanvas || state.artworkSource !== state.drawCanvas;
      initDrawSurface();
      if (isNewDrawCanvas) {
        state.arProjectId = '';
        state.layerTextureAssignments = {};
        state.layerVisibility = {};
      }
      setStage(1);
      showAlert('Draw directly on the canvas with mouse or finger; release to trace & extrude.', 'info');
    } else {
      renderActiveStage();
    }
  });

  btnClearDraw.addEventListener('click', () => {
    if (!state.drawCanvas) initDrawSurface();
    const ctx = state.drawCanvas.getContext('2d');
    ctx.fillStyle = '#f4f3ee';
    ctx.fillRect(0, 0, state.drawCanvas.width, state.drawCanvas.height);
    rebuildPreparedArtwork();
    runTraceNow();
  });

  function pointerToCanvas(e) {
    const rect = dom.canvas2d.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * state.drawCanvas.width,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * state.drawCanvas.height,
    };
  }

  dom.canvas2d.addEventListener('pointerdown', (e) => {
    if (!state.drawMode || state.stage !== 1) return;
    if (!state.drawCanvas) initDrawSurface();
    state.drawing = true;
    dom.canvas2d.setPointerCapture(e.pointerId);
    const pt = pointerToCanvas(e);
    const ctx = state.drawCanvas.getContext('2d');
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 24;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.lineTo(pt.x + 0.1, pt.y + 0.1);
    ctx.stroke();
    rebuildPreparedArtwork();
    renderActiveStage();
  });

  dom.canvas2d.addEventListener('pointermove', (e) => {
    if (!state.drawing || !state.drawMode || state.stage !== 1) return;
    const pt = pointerToCanvas(e);
    const ctx = state.drawCanvas.getContext('2d');
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    rebuildPreparedArtwork();
    renderActiveStage();
  });

  const endStroke = () => {
    if (!state.drawing) return;
    state.drawing = false;
    rebuildPreparedArtwork();
    scheduleTrace();
    if (state.stage === 1) completeLessonActivity(1);
  };
  dom.canvas2d.addEventListener('pointerup', endStroke);
  dom.canvas2d.addEventListener('pointercancel', endStroke);

  // Material finish & lighting presets (Stage 04)
  const MAT_PRESETS = {
    clay: { extRoughness: 0.72, extMetalness: 0.04, extClearcoat: 0.1, extTexMode: 'none' },
    riso: { extRoughness: 0.85, extMetalness: 0.0, extClearcoat: 0.05, extTexMode: 'swatch-0' },
    chrome: { extRoughness: 0.12, extMetalness: 0.92, extClearcoat: 0.85, extTexMode: 'none' },
    holo: { extRoughness: 0.22, extMetalness: 0.55, extClearcoat: 1.0, extTexMode: 'cycle' },
  };
  document.querySelectorAll('[data-mat-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = MAT_PRESETS[btn.dataset.matPreset];
      if (!p) return;
      Object.assign(state.settings, p);
      document.querySelectorAll('[data-mat-preset]').forEach((b) => b.classList.toggle('active', b === btn));
      syncInputsFromState();
      saveSettingsToStorage();
      rebuildExtrusion();
      if (state.stage === 4 && state.stats3d.meshes > 0) completeLessonActivity(4);
    });
  });

  document.querySelectorAll('[data-light-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.extLightPreset = btn.dataset.lightPreset;
      document.querySelectorAll('[data-light-preset]').forEach((b) => b.classList.toggle('active', b === btn));
      saveSettingsToStorage();
      if (state.stage3d) {
        state.stage3d.setLighting({ preset: state.settings.extLightPreset });
      }
    });
  });

  document.getElementById('btnPrintTarget').addEventListener('click', () => {
    setStage(1);
    setPanelOpen(false);
    setTimeout(() => window.print(), 120);
  });

  window.addEventListener('beforeprint', () => {
    if (!state.preparedCanvas) return;
    setStage(1);
    setPanelOpen(false);
    renderArtworkPreview(dom.canvas2d, buildMindArTargetCanvas(state.preparedCanvas), {
      showGuides: false,
      marginPct: state.settings.artMarginPct,
      widthMm: state.settings.artWidthMm,
    });
    document.documentElement.style.setProperty('--target-print-width', `${Number(state.settings.artWidthMm) || 150}mm`);
  });
  window.addEventListener('afterprint', () => {
    document.documentElement.style.removeProperty('--target-print-width');
    renderActiveStage();
  });

  document.querySelectorAll('[data-stage]').forEach((btn) => {
    btn.addEventListener('click', () => setStage(Number(btn.dataset.stage)));
  });

  document.querySelectorAll('[data-sample]').forEach((btn) => {
    btn.addEventListener('click', () => loadSample(btn.dataset.sample));
  });

  document.querySelectorAll('[data-trace-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.traceView = btn.dataset.traceView;
      document.querySelectorAll('[data-trace-view]').forEach((b) => b.classList.toggle('active', b === btn));
      dom.svgStage.dataset.view = state.settings.traceView;
      saveSettingsToStorage();
      if (state.stage === 2 && btn.dataset.traceView === 'wireframe') completeLessonActivity(2);
    });
  });

  document.querySelectorAll('[data-swatch-slot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeSwatchSlot = Number(btn.dataset.swatchSlot);
      syncSwatchInputsFromSlot();
      updateValueLabels();
      rebuildAllSwatches();
    });
  });

  document.querySelectorAll('[data-mind-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.settings.mindView = btn.dataset.mindView;
      document.querySelectorAll('[data-mind-view]').forEach((b) => b.classList.toggle('active', b === btn));
      renderActiveStage();
      if (state.stage === 5) completeLessonActivity(5);
    });
  });

  // Artwork controls
  const artIds = ['artWidthMm', 'artMarginPct', 'artBrightness', 'artContrast', 'artRotate', 'artShowGuides', 'artInvert'];
  for (const id of artIds) {
    document.getElementById(id).addEventListener('input', (e) => {
      state.settings[id] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      updateValueLabels();
      saveSettingsToStorage();
      rebuildPreparedArtwork();
      if (state.stage === 1) completeLessonActivity(1);
      if (state.stage === 1 || (state.stage === 5 && state.settings.mindView === 'features')) {
        renderActiveStage();
      }
      if (id === 'artBrightness' || id === 'artContrast' || id === 'artRotate' || id === 'artInvert') {
        scheduleTrace();
      }
    });
  }

  document.getElementById('stageBackdrop').addEventListener('change', (e) => {
    state.settings.stageBackdrop = e.target.value;
    dom.viewport.dataset.backdrop = state.settings.stageBackdrop;
    if (state.stage3d) state.stage3d.setBackdrop(state.settings.stageBackdrop, Boolean(state.webcamStream));
    saveSettingsToStorage();
  });

  // Trace controls
  const traceIds = ['traceColors', 'traceMaxPx', 'traceSimplify', 'traceSpeckle', 'traceBgTol', 'tracePrecision', 'traceClearBg'];
  for (const id of traceIds) {
    document.getElementById(id).addEventListener('input', (e) => {
      state.settings[id] = e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value);
      updateValueLabels();
      saveSettingsToStorage();
      scheduleTrace();
    });
  }
  document.getElementById('btnRunTrace').addEventListener('click', runTraceNow);

  // Texture controls
  const texMap = {
    texPattern: 'pattern',
    texSpacing: 'spacing',
    texSize: 'size',
    texAngle: 'angle',
    texJitter: 'jitter',
    texSeed: 'seed',
    texFg: 'fg',
    texBg: 'bg',
    texTransparent: 'transparent',
  };
  for (const [id, key] of Object.entries(texMap)) {
    document.getElementById(id).addEventListener('input', (e) => {
      const sw = state.swatches[state.activeSwatchSlot];
      sw.customImage = null;
      sw[key] =
        e.target.type === 'checkbox'
          ? e.target.checked
          : e.target.type === 'range'
            ? Number(e.target.value)
            : e.target.value;
      updateValueLabels();
      saveSettingsToStorage();
      rebuildAllSwatches();
      if (state.stage === 3) completeLessonActivity(3);
    });
  }

  document.getElementById('btnSamplePaletteToTex').addEventListener('click', () => {
    const colors = state.traceInfo.colors;
    if (!colors || colors.length < 2) {
      showAlert('Run trace on a multi-color artwork first to pull palette colors.', 'info');
      return;
    }
    const sw = state.swatches[state.activeSwatchSlot];
    sw.customImage = null;
    sw.fg = colors[0];
    sw.bg = colors[1];
    syncSwatchInputsFromSlot();
    rebuildAllSwatches();
    saveSettingsToStorage();
  });

  // Extrude 3D controls
  const geoIds = ['extDepth', 'extStepZ', 'extCurveSegs', 'extBevel', 'extBevelSize', 'extTexMode', 'extLayerMode', 'extUvScale', 'extRoughness', 'extMetalness', 'extClearcoat', 'extWireframe'];
  for (const id of geoIds) {
    document.getElementById(id).addEventListener('input', (e) => {
      state.settings[id] =
        e.target.type === 'checkbox'
          ? e.target.checked
          : e.target.type === 'range'
            ? Number(e.target.value)
            : e.target.value;
      if (id === 'extTexMode') {
        for (const layer of state.stage3d?.layers || []) state.layerTextureAssignments[layer.id] = state.settings.extTexMode;
      }
      updateValueLabels();
      saveSettingsToStorage();
      rebuildExtrusion();
      if (state.stage === 4 && state.stats3d.meshes > 0) completeLessonActivity(4);
    });
  }

  for (const id of ['extKeyLight', 'extAutoRot', 'extGrid']) {
    document.getElementById(id).addEventListener('input', (e) => {
      state.settings[id] = e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value);
      updateValueLabels();
      saveSettingsToStorage();
      if (state.stage3d) {
        state.stage3d.setLighting({
          keyIntensity: Number(state.settings.extKeyLight),
          autoRotateSpeed: Number(state.settings.extAutoRot),
        });
        state.stage3d.setGridVisible(state.settings.extGrid);
      }
    });
  }
  document.getElementById('btnResetCamera').addEventListener('click', () => state.stage3d?.resetCamera());

  // MindAR controls
  for (const id of ['mindScale', 'mindOffsetZ', 'mindTiltX', 'mindCycleSec', 'mindShowTargetCard']) {
    document.getElementById(id).addEventListener('input', (e) => {
      state.settings[id] = e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value);
      updateValueLabels();
      saveSettingsToStorage();
      if (state.stage === 5) renderActiveStage();
    });
  }
  dom.btnToggleWebcam.addEventListener('click', toggleWebcam);

  // Export settings
  for (const id of ['expTitle', 'expSlug', 'expLaunchUrl', 'expIncludeSvg', 'expIncludeSwatches']) {
    document.getElementById(id).addEventListener('input', (e) => {
      state.settings[id] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
      saveSettingsToStorage();
      refreshExportSummary();
    });
  }

  // File pickers + stage drag/drop
  document.getElementById('btnLoadArt').addEventListener('click', () => dom.fileArtInput.click());
  dom.fileArtInput.addEventListener('change', (e) => {
    handleArtworkFile(e.target.files?.[0]);
    e.target.value = '';
  });
  dom.fileMindInput.addEventListener('change', (e) => {
    handleMindFile(e.target.files?.[0]);
    e.target.value = '';
  });
  dom.fileSwatchInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const img = await loadImageFromFile(file, {
        maxBytes: state.budget.max_ar_project_mb,
        maxEdge: state.budget.max_image_edge_px,
        maxPixels: state.budget.max_image_pixels,
      });
      state.swatches[state.activeSwatchSlot].customImage = img;
      rebuildAllSwatches();
    } catch (err) {
      showAlert(err.message);
    }
  });

  dom.fileAnimatedTextureInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const mediaName = file.name.toLowerCase();
    const isGif = file.type === 'image/gif' || mediaName.endsWith('.gif');
    const isVideo = /\.(mp4|webm|mov|m4v|ogg|ogv)$/i.test(mediaName)
      || ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v', 'video/ogg'].includes(file.type);
    if (!isGif && !isVideo) {
      showAlert('Choose a GIF, MP4, WebM, MOV, M4V, or OGG video file.');
      return;
    }
    const maxMediaBytes = (state.budget.max_animated_media_mb || 16) * 1024 * 1024;
    if (file.size > maxMediaBytes) {
      showAlert(`Choose animated media smaller than ${state.budget.max_animated_media_mb || 16} MB.`);
      return;
    }
    const checkMediaDimensions = (width, height) => {
      const maxEdge = state.budget.max_animated_media_edge_px || 2048;
      if (!width || !height || Math.max(width, height) > maxEdge) {
        throw new Error(`Animated media must have a longest edge of ${maxEdge} pixels or less.`);
      }
    };
    if (isGif) {
      const header = new Uint8Array(await file.slice(0, 10).arrayBuffer());
      if (header.length >= 10 && String.fromCharCode(...header.slice(0, 3)) === 'GIF') {
        const width = header[6] | (header[7] << 8);
        const height = header[8] | (header[9] << 8);
        try { checkMediaDimensions(width, height); } catch (err) { showAlert(err.message); return; }
      }
    }
    const url = URL.createObjectURL(file);
    let element = null;
    try {
      if (isGif) {
        element = new Image();
        element.src = url;
        await element.decode();
        checkMediaDimensions(element.naturalWidth, element.naturalHeight);
      } else {
        element = document.createElement('video');
        element.muted = true;
        element.loop = true;
        element.playsInline = true;
        element.preload = 'metadata';
        element.src = url;
        element.load();
        if (element.readyState < 1) await new Promise((resolve, reject) => {
          element.addEventListener('loadedmetadata', resolve, { once: true });
          element.addEventListener('error', () => reject(new Error('This video format cannot play in this browser.')), { once: true });
        });
        checkMediaDimensions(element.videoWidth, element.videoHeight);
        element.play().catch(() => {});
        if (element.readyState < 2) await new Promise((resolve, reject) => {
          element.addEventListener('loadeddata', resolve, { once: true });
          element.addEventListener('error', () => reject(new Error('This video format cannot play in this browser.')), { once: true });
        });
      }
      const old = state.animatedMedia;
      state.animatedMedia = { file, url, element, kind: isGif ? 'gif' : 'video' };
      const s3d = ensureStage3D();
      s3d?.setAnimatedMedia(state.animatedMedia);
      if (old) {
        old.element.pause?.();
        old.element.removeAttribute?.('src');
        URL.revokeObjectURL(old.url);
      }
      state.settings.extTexMode = 'media';
      for (const layer of s3d?.layers || []) state.layerTextureAssignments[layer.id] = 'media';
      document.getElementById('extTexMode').value = 'media';
      dom.animatedTextureStatus.textContent = `${file.name} · ${isGif ? 'GIF' : 'looping video'} · export the ZIP to keep the source.`;
      document.getElementById('btnClearAnimatedTexture').disabled = false;
      saveSettingsToStorage();
      rebuildExtrusion();
      showAlert('Animated texture loaded. GLB export captures one frame; the ZIP includes the source media.', 'info');
    } catch (err) {
      element?.pause?.();
      element?.removeAttribute?.('src');
      element?.load?.();
      URL.revokeObjectURL(url);
      showAlert(err.message || 'Could not load this animated texture.');
    }
  });

  document.getElementById('btnClearAnimatedTexture').addEventListener('click', () => {
    if (!state.animatedMedia) return;
    state.stage3d?.setAnimatedMedia(null);
    state.animatedMedia.element.pause?.();
    state.animatedMedia.element.removeAttribute?.('src');
    URL.revokeObjectURL(state.animatedMedia.url);
    state.animatedMedia = null;
    for (const [id, mode] of Object.entries(state.layerTextureAssignments)) {
      if (mode === 'media') state.layerTextureAssignments[id] = 'none';
    }
    if (state.settings.extTexMode === 'media') state.settings.extTexMode = 'none';
    document.getElementById('extTexMode').value = state.settings.extTexMode;
    dom.animatedTextureStatus.textContent = 'No animated texture loaded.';
    document.getElementById('btnClearAnimatedTexture').disabled = true;
    rebuildExtrusion();
  });

  dom.viewport.addEventListener('dragover', (e) => {
    e.preventDefault();
    dom.viewport.classList.add('is-dragover');
  });
  dom.viewport.addEventListener('dragleave', (e) => {
    if (e.target === dom.viewport) dom.viewport.classList.remove('is-dragover');
  });
  dom.viewport.addEventListener('drop', (e) => {
    e.preventDefault();
    dom.viewport.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleArtworkFile(file);
  });

  // Top & Export buttons
  document.getElementById('btnQuickPng').addEventListener('click', doExportPng);
  document.getElementById('btnQuickGlb').addEventListener('click', doExportGlb);
  document.getElementById('btnQuickZip').addEventListener('click', doExportZip);
  document.getElementById('btnPanelZip').addEventListener('click', doExportZip);
  document.getElementById('btnExportZipMain').addEventListener('click', doExportZip);
  document.getElementById('btnExportGlbMain').addEventListener('click', doExportGlb);
  document.getElementById('btnExportSvgMain').addEventListener('click', () => {
    if (!state.traceInfo.svg) return;
    triggerBlobDownload(new Blob([state.traceInfo.svg], { type: 'image/svg+xml' }), `${sanitizeSlug(state.settings.expSlug)}.svg`);
  });
  document.getElementById('btnExportArtMain').addEventListener('click', async () => {
    if (!state.preparedCanvas) return;
    const blob = await canvasToPngBlob(state.preparedCanvas);
    triggerBlobDownload(blob, `${sanitizeSlug(state.settings.expSlug)}-artwork.png`);
  });
  document.getElementById('btnExportSwatchMain').addEventListener('click', async () => {
    const blob = await canvasToPngBlob(state.swatchCanvases[state.activeSwatchSlot]);
    triggerBlobDownload(blob, `${sanitizeSlug(state.settings.expSlug)}-swatch-${state.activeSwatchSlot + 1}.png`);
  });
  document.getElementById('btnExportJsonMain').addEventListener('click', () => {
    const manifest = buildProjectManifest({
      settings: state.settings,
      budget: state.budget,
      traceInfo: state.traceInfo,
      stats3d: state.stats3d,
      mindAnalysis: state.mindAnalysis,
      mindFile: state.mindFile,
      animatedMedia: state.animatedMedia,
      layerTextureAssignments: state.layerTextureAssignments,
      layerVisibility: state.layerVisibility,
      layers: state.stage3d?.layers || [],
    });
    triggerBlobDownload(new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' }), 'project.json');
  });

  // Lesson card navigation & persisted manual minimize
  const LESSON_KEY = 'rgvxr.arte101.lessonCollapsed';
  function setLessonCollapsed(collapsed, persist = false) {
    dom.lessonCard.classList.toggle('is-collapsed', collapsed);
    dom.btnLessonToggle.textContent = collapsed ? '+' : '−';
    dom.btnLessonToggle.setAttribute('aria-expanded', String(!collapsed));
    if (persist) {
      try { localStorage.setItem(LESSON_KEY, collapsed ? '1' : '0'); } catch { /* ignore */ }
    }
  }
  dom.btnLessonNext.addEventListener('click', () => {
    setStage(state.stage >= 6 ? 1 : state.stage + 1);
  });
  dom.btnLessonAction.addEventListener('click', runLessonActivity);
  document.getElementById('btnOpenArFromPanel').addEventListener('click', openProjectInAr);
  document.getElementById('btnClearArProjects').addEventListener('click', async () => {
    if (!window.confirm('Clear all saved AR projects from this browser? Existing local viewer links will stop working.')) return;
    try {
      await clearArExperiences();
      state.arProjectId = '';
      state.settings.expLaunchUrl = '';
      document.getElementById('expLaunchUrl').value = '';
      saveSettingsToStorage();
      showAlert('Saved AR projects cleared from this browser.', 'success');
    } catch (error) {
      showAlert(error.message || 'Could not clear saved AR projects.');
    }
  });
  dom.btnLessonToggle.addEventListener('click', () => {
    setLessonCollapsed(!dom.lessonCard.classList.contains('is-collapsed'), true);
  });
  try {
    if (localStorage.getItem(LESSON_KEY) === '1') setLessonCollapsed(true, false);
  } catch { /* ignore */ }

  // Panel / Menu / Alert controls
  dom.btnPanelToggle.addEventListener('click', () => setPanelOpen(dom.configPanel.hidden));
  dom.btnClosePanel.addEventListener('click', () => setPanelOpen(false));
  dom.btnMenuOpen.addEventListener('click', () => setMenuOpen(dom.toolsModal.hidden));
  dom.btnMenuClose.addEventListener('click', () => setMenuOpen(false));
  dom.toolsModal.addEventListener('click', (e) => {
    if (e.target === dom.toolsModal) setMenuOpen(false);
  });
  dom.stageAlertClose.addEventListener('click', hideAlert);

  document.getElementById('btnCopyCfg').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(state.settings, null, 2));
      showAlert('Studio settings JSON copied to clipboard.', 'info');
    } catch {
      showAlert('Clipboard copy blocked by browser.', 'info');
    }
  });

  document.getElementById('btnResetCfg').addEventListener('click', () => {
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    state.settings = {
      ...DEFAULT_SETTINGS,
      traceColors: state.budget.trace.default_colors ?? state.budget.max_colors,
      traceMaxPx: state.budget.input_max_px,
      traceSimplify: state.budget.trace.simplify,
      traceSpeckle: state.budget.trace.filter_speckle,
      traceBgTol: state.budget.trace.background_tolerance_pct,
      tracePrecision: state.budget.trace.path_precision,
      extCurveSegs: state.budget.curve_segments,
    };
    state.swatches = DEFAULT_SWATCHES.map((s) => ({ ...s }));
    dom.viewport.dataset.backdrop = state.settings.stageBackdrop;
    syncInputsFromState();
    rebuildPreparedArtwork();
    rebuildAllSwatches();
    runTraceNow();
    showAlert('All studio settings reset to pipeline-budget.json defaults.', 'info');
  });

  document.addEventListener('click', (e) => {
    const jump = e.target.closest('[data-jump]');
    if (!jump) return;
    e.preventDefault();
    setMenuOpen(false);
    setStage(Number(jump.dataset.jump));
  });

  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName || '');
    if (e.key === 'Escape') {
      setMenuOpen(false);
      hideAlert();
      return;
    }
    if (typing) return;
    if (e.key === 'ArrowRight') setStage(state.stage + 1);
    else if (e.key === 'ArrowLeft') setStage(state.stage - 1);
    else if (e.key === 's' || e.key === 'S') setPanelOpen(dom.configPanel.hidden);
    else if (e.key === 'm' || e.key === 'M') setMenuOpen(dom.toolsModal.hidden);
    else if (e.key === ' ' && (state.stage === 4 || state.stage === 5) && state.stage3d) {
      e.preventDefault();
      state.stage3d.autoRotatePaused = !state.stage3d.autoRotatePaused;
    }
  });
}

async function boot() {
  state.completedStages = new Set(readStudioHistory().completedStages);
  try {
    if (localStorage.getItem('rgvxr.arte101.lessonCollapsed') === '1') {
      dom.lessonCard.classList.add('is-collapsed');
      dom.btnLessonToggle.textContent = '+';
      dom.btnLessonToggle.setAttribute('aria-expanded', 'false');
    }
  } catch { /* ignore */ }

  const { budget, fromFile } = await loadPipelineBudget();
  state.budget = budget;
  state.budgetFromFile = fromFile;

  // Apply single-owner pipeline-budget.json defaults before restoring user overrides
  state.settings.traceColors = budget.trace.default_colors ?? budget.max_colors;
  state.settings.traceMaxPx = budget.input_max_px;
  state.settings.traceSimplify = budget.trace.simplify;
  state.settings.traceSpeckle = budget.trace.filter_speckle;
  state.settings.traceBgTol = budget.trace.background_tolerance_pct;
  state.settings.tracePrecision = budget.trace.path_precision;
  state.settings.extCurveSegs = budget.curve_segments;

  restoreSettingsFromStorage();
  // The editor does not restore every imported image and media asset after reload.
  state.arProjectId = '';
  state.layerTextureAssignments = {};
  state.layerVisibility = {};
  state.settings.expLaunchUrl = ''; // A local project link exists only after this session creates it.
  dom.viewport.dataset.backdrop = state.settings.stageBackdrop;

  bindControls();
  syncInputsFromState();
  rebuildAllSwatches();

  // Keep the lesson flow first; open configuration only when a learner asks for it.
  const compactQuery = window.matchMedia('(max-width: 960px)');
  setPanelOpen(false);
  compactQuery.addEventListener('change', (e) => {
    if (e.matches) setPanelOpen(false);
  });

  // Load simple lettering so every stage starts with a clear trace example.
  await loadSample('lettering', false);

  const hashMatch = location.hash.match(/stage-(\d)/);
  const initialStage = hashMatch ? Number(hashMatch[1]) : 1;
  setStage(initialStage >= 1 && initialStage <= 6 ? initialStage : 1);

  // Read-only telemetry handle for automated QA verification
  window.__ARTE101_STATE__ = () => ({
    stage: state.stage,
    budgetFromFile: state.budgetFromFile,
    artwork: { name: state.artworkName, width: state.preparedCanvas?.width || 0, height: state.preparedCanvas?.height || 0 },
    trace: { pathCount: state.traceInfo.pathCount, colorCount: state.traceInfo.colors.length },
    extrude: state.stats3d,
    mindar: state.mindAnalysis
      ? { score: state.mindAnalysis.score, keypoints: state.mindAnalysis.keypointCount, grade: state.mindAnalysis.grade }
      : null,
    trackingMode: 'mindar-image',
    webglError: state.webglError,
  });
}

boot();
