/**
 * Pure client-side image, trace, texture, and MindAR target quality pipelines.
 * Reads limits from ../pipeline-budget.json and mirrors extrude/source/src/utils/bitmapTrace.ts.
 */

export const FALLBACK_BUDGET = Object.freeze({
  input_max_px: 768,
  max_colors: 6,
  max_paths: 400,
  max_meshes: 20,
  max_vertices: 100000,
  curve_segments: 8,
  max_glb_mb: 2,
  max_ar_project_mb: 25,
  max_ar_storage_mb: 50,
  max_animated_media_mb: 12,
  max_animated_media_edge_px: 1536,
  max_ar_zip_mb: 25,
  max_image_edge_px: 4096,
  max_image_pixels: 4194304,
  trace: {
    default_colors: 3,
    simplify: 3,
    filter_speckle: 96,
    path_precision: 2,
    background_tolerance_pct: 45,
  },
});

const MAX_RGB_DISTANCE = Math.sqrt(3 * 255 * 255);
const TRANSPARENT_ALPHA_CUTOFF = 16;
const MIN_SEED_DISTANCE_SQ = 24 * 24;

const PATH_ELEMENT_RE = /<path\b([^>]*?)(?:\/>|>\s*<\/path>)/gi;
const ZERO_OPACITY_ATTR_RE = /(?:^|\s)(?:fill-)?opacity\s*=\s*["']\s*0(?:\.0+)?\s*["']/i;
const NONE_OR_TRANSPARENT_FILL_RE = /(?:^|\s)fill\s*=\s*["']\s*(?:none|transparent)\s*["']/i;
const STYLE_ATTR_RE = /(?:^|\s)style\s*=\s*["']([^"']*)["']/i;
const ZERO_OPACITY_STYLE_RE = /(?:^|[;\s])(?:fill-)?opacity\s*:\s*0(?:\.0+)?(?:\s*;|\s*$)/i;
const NONE_FILL_STYLE_RE = /(?:^|[;\s])fill\s*:\s*(?:none|transparent)(?:\s*;|\s*$)/i;

export async function loadPipelineBudget() {
  try {
    const res = await fetch('../pipeline-budget.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    return {
      budget: {
        ...FALLBACK_BUDGET,
        ...data,
        trace: { ...FALLBACK_BUDGET.trace, ...(data.trace || {}) },
      },
      fromFile: true,
    };
  } catch {
    return { budget: FALLBACK_BUDGET, fromFile: false };
  }
}

/** Deterministic PRNG (mulberry32) so texture patterns are always reproducible. */
export function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function loadImageFromUrl(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load image: ' + url));
    img.src = url;
  });
}

async function readImageDimensions(file) {
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || '')) {
    const documentXml = new DOMParser().parseFromString(await file.text(), 'image/svg+xml');
    if (documentXml.querySelector('parsererror')) throw new Error('The SVG file is malformed.');
    const svg = documentXml.documentElement;
    const cssPixels = (value, fallback) => {
      const match = String(value || '').trim().match(/^([\d.]+)\s*(px|in|cm|mm|pt|pc)?$/i);
      if (!match) return fallback;
      const number = Number(match[1]);
      const factor = { in:96, cm:96 / 2.54, mm:96 / 25.4, pt:96 / 72, pc:16 }[(match[2] || 'px').toLowerCase()] || 1;
      return number * factor;
    };
    const viewBox = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const width = cssPixels(svg.getAttribute('width'), viewBox.length === 4 ? viewBox[2] : 300);
    const height = cssPixels(svg.getAttribute('height'), viewBox.length === 4 ? viewBox[3] : 150);
    const viewWidth = viewBox.length === 4 ? viewBox[2] : width;
    const viewHeight = viewBox.length === 4 ? viewBox[3] : height;
    if (width > 0 && height > 0 && viewWidth > 0 && viewHeight > 0) {
      return { width, height, viewWidth, viewHeight, svg: true };
    }
    throw new Error('The SVG needs positive dimensions or a positive viewBox.');
  }

  const bytes = new Uint8Array(await file.slice(0, Math.min(file.size, 2 * 1024 * 1024)).arrayBuffer());
  const ascii = (start, length) => String.fromCharCode(...bytes.subarray(start, start + length));
  const u16be = (offset) => (bytes[offset] << 8) | bytes[offset + 1];
  const u16le = (offset) => bytes[offset] | (bytes[offset + 1] << 8);
  const u24le = (offset) => bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
  const u32be = (offset) => ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;

  if (ascii(0, 8) === '\x89PNG\r\n\x1a\n' && bytes.length >= 24) {
    return { width: u32be(16), height: u32be(20) };
  }
  if (/^GIF8[79]a$/.test(ascii(0, 6)) && bytes.length >= 10) {
    return { width: u16le(6), height: u16le(8) };
  }
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const kind = ascii(offset, 4);
      const size = (bytes[offset + 4] | (bytes[offset + 5] << 8) | (bytes[offset + 6] << 16) | (bytes[offset + 7] << 24)) >>> 0;
      const data = offset + 8;
      const next = data + size + (size & 1);
      if (!Number.isSafeInteger(size) || next <= offset) {
        throw new Error('The WebP header contains an invalid chunk size.');
      }
      if (kind === 'VP8X' && size >= 10 && data + 10 <= bytes.length) return { width: u24le(data + 4) + 1, height: u24le(data + 7) + 1 };
      if (kind === 'VP8L' && size >= 5 && data + 5 <= bytes.length && bytes[data] === 0x2f) {
        const b0 = bytes[data + 1], b1 = bytes[data + 2], b2 = bytes[data + 3], b3 = bytes[data + 4];
        return { width: 1 + b0 + ((b1 & 0x3f) << 8), height: 1 + ((b1 & 0xc0) >> 6) + (b2 << 2) + ((b3 & 0x0f) << 10) };
      }
      if (kind === 'VP8 ' && size >= 10 && data + 10 <= bytes.length && bytes[data + 3] === 0x9d && bytes[data + 4] === 0x01 && bytes[data + 5] === 0x2a) {
        return { width: u16le(data + 6) & 0x3fff, height: u16le(data + 8) & 0x3fff };
      }
      if (next > bytes.length) throw new Error('The WebP header ends before its dimensions.');
      offset = next;
    }
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) { offset++; continue; }
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      const length = u16be(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return { height: u16be(offset + 3), width: u16be(offset + 5) };
      }
      offset += length;
    }
  }
  throw new Error('Could not read image dimensions. Use PNG, JPG, WebP, or SVG.');
}

export async function loadImageFromFile(file, limits = {}) {
  const maxBytes = (limits.maxBytes || 25) * 1024 * 1024;
  const maxEdge = limits.maxEdge || FALLBACK_BUDGET.max_image_edge_px;
  const maxPixels = limits.maxPixels || FALLBACK_BUDGET.max_image_pixels;
  if (file.size > maxBytes) throw new Error(`Images must be smaller than ${(maxBytes / (1024 * 1024)).toFixed(0)} MB.`);
  const dimensions = await readImageDimensions(file);
  const { width, height } = dimensions;
  const measuredWidths = [width, dimensions.viewWidth].filter(Number.isFinite);
  const measuredHeights = [height, dimensions.viewHeight].filter(Number.isFinite);
  if (!width || !height || Math.max(...measuredWidths) > maxEdge || Math.max(...measuredHeights) > maxEdge
    || Math.max(...measuredWidths) * Math.max(...measuredHeights) > maxPixels) {
    throw new Error(`Images must stay within ${maxEdge} pixels per edge and ${maxPixels.toLocaleString()} total pixels.`);
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const dimensionsMatch = dimensions.svg
        ? img.naturalWidth <= maxEdge && img.naturalHeight <= maxEdge && img.naturalWidth * img.naturalHeight <= maxPixels
        : (img.naturalWidth === width && img.naturalHeight === height)
          || (img.naturalWidth === height && img.naturalHeight === width);
      if (!dimensionsMatch) {
        reject(new Error('The decoded image dimensions do not match its file header.'));
        return;
      }
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image file: ' + file.name));
    };
    img.src = url;
  });
}

/**
 * Renders the source artwork into a clean working canvas with rotation,
 * brightness, contrast, and optional invert applied.
 */
export function buildPreparedArtworkCanvas(source, opts) {
  const srcW = source.naturalWidth || source.width || 768;
  const srcH = source.naturalHeight || source.height || 768;
  const rotDeg = ((Number(opts.rotate) || 0) % 360 + 360) % 360;
  const swap = rotDeg === 90 || rotDeg === 270;
  const maxSide = 1024;
  const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
  const outW = Math.max(1, Math.round((swap ? srcH : srcW) * scale));
  const outH = Math.max(1, Math.round((swap ? srcW : srcH) * scale));

  const c = document.createElement('canvas');
  c.width = outW;
  c.height = outH;
  const ctx = c.getContext('2d', { willReadFrequently: true });

  const bright = Number(opts.brightness ?? 100);
  const contrast = Number(opts.contrast ?? 100);
  const invert = opts.invert ? ' invert(1)' : '';
  ctx.filter = `brightness(${bright}%) contrast(${contrast}%)${invert}`;
  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((rotDeg * Math.PI) / 180);
  const drawW = Math.round(srcW * scale);
  const drawH = Math.round(srcH * scale);
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
  ctx.filter = 'none';
  return c;
}

/**
 * Flattens transparent artwork onto the same white paper used by print.
 * MindAR reads grayscale RGB data and does not use alpha as a paper color.
 */
export function buildMindArTargetCanvas(preparedCanvas) {
  const target = document.createElement('canvas');
  target.width = preparedCanvas.width;
  target.height = preparedCanvas.height;
  const ctx = target.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, target.width, target.height);
  ctx.drawImage(preparedCanvas, 0, 0);
  return target;
}

/** Draws stage 01 artwork preview with optional print quiet-margin guides. */
export function renderArtworkPreview(targetCanvas, preparedCanvas, opts) {
  const w = preparedCanvas.width;
  const h = preparedCanvas.height;
  targetCanvas.width = w;
  targetCanvas.height = h;
  const ctx = targetCanvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(preparedCanvas, 0, 0);

  if (opts.showGuides) {
    const marginPct = Math.max(0, Math.min(20, Number(opts.marginPct) || 0)) / 100;
    const mx = Math.round(w * marginPct);
    const my = Math.round(h * marginPct);

    ctx.save();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.lineWidth = Math.max(1.5, w / 420);
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(mx + 0.5, my + 0.5, w - mx * 2 - 1, h - my * 2 - 1);

    // Center crosshair
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    const cx = w / 2;
    const cy = h / 2;
    const arm = Math.max(14, Math.min(w, h) * 0.03);
    ctx.beginPath();
    ctx.moveTo(cx - arm, cy);
    ctx.lineTo(cx + arm, cy);
    ctx.moveTo(cx, cy - arm);
    ctx.lineTo(cx, cy + arm);
    ctx.stroke();

    // Dimension tag at top-left inside frame
    const widthMm = Number(opts.widthMm) || 150;
    const heightMm = Math.round((widthMm * h) / w);
    const label = `${widthMm} × ${heightMm} MM · MARGIN ${Math.round(marginPct * 100)}%`;
    ctx.font = `700 ${Math.max(11, Math.round(w / 56))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = '#000000';
    ctx.fillRect(mx + 8, my + 8, tw + 14, Math.max(20, Math.round(w / 34)));
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, mx + 15, my + 8 + Math.max(20, Math.round(w / 34)) / 2);
    ctx.restore();
  }
}

/* ---- Stage 02: Bitmap Outline Trace (mirrors extrude/source/src/utils/bitmapTrace.ts) ---- */

export function computeDownscaleSize(width, height, maxPx) {
  if (width <= 0 || height <= 0 || maxPx <= 0) return { width: 0, height: 0 };
  const longEdge = Math.max(width, height);
  if (longEdge <= maxPx) return { width, height };
  const scale = maxPx / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function medianChannel(histogram, total) {
  const target = Math.floor(total / 2);
  let cumulative = 0;
  for (let value = 0; value < 256; value++) {
    cumulative += histogram[value];
    if (cumulative > target) return value;
  }
  return 0;
}

function estimateBorderColor(data, width, height) {
  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);
  let count = 0;
  const addBorderPixel = (x, y) => {
    const offset = (y * width + x) * 4;
    if (data[offset + 3] <= TRANSPARENT_ALPHA_CUTOFF) return;
    histR[data[offset]]++;
    histG[data[offset + 1]]++;
    histB[data[offset + 2]]++;
    count++;
  };
  for (let x = 0; x < width; x++) {
    addBorderPixel(x, 0);
    if (height > 1) addBorderPixel(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    addBorderPixel(0, y);
    if (width > 1) addBorderPixel(width - 1, y);
  }
  if (count === 0) return { hasColor: false, r: 0, g: 0, b: 0 };
  return {
    hasColor: true,
    r: medianChannel(histR, count),
    g: medianChannel(histG, count),
    b: medianChannel(histB, count),
  };
}

export function floodClearBackground(imageData, tolerancePct) {
  const { width, height, data } = imageData;
  const totalPixels = width * height;
  if (width <= 0 || height <= 0) return imageData;

  const bg = estimateBorderColor(data, width, height);
  const threshold = (Math.max(0, tolerancePct) / 100) * MAX_RGB_DISTANCE;
  const thresholdSq = threshold * threshold;

  const isBackground = (pixelIndex) => {
    const offset = pixelIndex * 4;
    if (data[offset + 3] <= TRANSPARENT_ALPHA_CUTOFF) return true;
    if (!bg.hasColor) return false;
    const dr = data[offset] - bg.r;
    const dg = data[offset + 1] - bg.g;
    const db = data[offset + 2] - bg.b;
    return dr * dr + dg * dg + db * db <= thresholdSq;
  };

  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  let head = 0;
  let tail = 0;
  const tryEnqueue = (x, y) => {
    const idx = y * width + x;
    if (visited[idx] || !isBackground(idx)) return;
    visited[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < width; x++) {
    tryEnqueue(x, 0);
    if (height > 1) tryEnqueue(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    tryEnqueue(0, y);
    if (width > 1) tryEnqueue(width - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const offset = idx * 4;
    data[offset] = 0;
    data[offset + 1] = 0;
    data[offset + 2] = 0;
    data[offset + 3] = 0;

    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) tryEnqueue(x - 1, y);
    if (x + 1 < width) tryEnqueue(x + 1, y);
    if (y > 0) tryEnqueue(x, y - 1);
    if (y + 1 < height) tryEnqueue(x, y + 1);
  }

  for (let i = 0; i < totalPixels; i++) {
    const offset = i * 4;
    if (data[offset + 3] === 0) {
      data[offset] = 0;
      data[offset + 1] = 0;
      data[offset + 2] = 0;
    }
  }
  return imageData;
}

function isTransparentPathAttrs(attrs) {
  if (ZERO_OPACITY_ATTR_RE.test(attrs) || NONE_OR_TRANSPARENT_FILL_RE.test(attrs)) return true;
  const styleMatch = attrs.match(STYLE_ATTR_RE);
  if (!styleMatch) return false;
  const style = styleMatch[1];
  return ZERO_OPACITY_STYLE_RE.test(style) || NONE_FILL_STYLE_RE.test(style);
}

export function stripTransparentPaths(svg) {
  return svg.replace(PATH_ELEMENT_RE, (full, attrs) => (isTransparentPathAttrs(attrs) ? '' : full));
}

function buildTracePalette(imageData, maxColors) {
  const { width, height, data } = imageData;
  const totalPixels = width * height;
  const buckets = new Map();
  let hasTransparent = false;
  let opaqueCount = 0;

  for (let i = 0; i < totalPixels; i++) {
    const offset = i * 4;
    const a = data[offset + 3];
    if (a <= TRANSPARENT_ALPHA_CUTOFF) {
      hasTransparent = true;
      continue;
    }
    opaqueCount++;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.sumR += r;
      bucket.sumG += g;
      bucket.sumB += b;
      bucket.count++;
    } else {
      buckets.set(key, { sumR: r, sumG: g, sumB: b, count: 1 });
    }
  }

  if (opaqueCount === 0) return { palette: [], opaqueCount: 0, hexPalette: [] };

  const minBucketCount = Math.max(2, Math.floor(opaqueCount * 0.001));
  let candidates = Array.from(buckets.values(), (b) => ({
    r: Math.round(b.sumR / b.count),
    g: Math.round(b.sumG / b.count),
    b: Math.round(b.sumB / b.count),
    count: b.count,
  }));
  const substantial = candidates.filter((c) => c.count >= minBucketCount);
  if (substantial.length > 0) candidates = substantial;
  candidates.sort((a, b) => b.count - a.count);

  const seeds = [{ r: candidates[0].r, g: candidates[0].g, b: candidates[0].b, a: 255 }];
  while (seeds.length < maxColors && seeds.length < candidates.length) {
    let bestCandidate = null;
    let bestMinDistSq = -1;
    for (const candidate of candidates) {
      let minDistSq = Infinity;
      for (const seed of seeds) {
        const dr = candidate.r - seed.r;
        const dg = candidate.g - seed.g;
        const db = candidate.b - seed.b;
        const distSq = dr * dr + dg * dg + db * db;
        if (distSq < minDistSq) minDistSq = distSq;
      }
      if (minDistSq > bestMinDistSq) {
        bestMinDistSq = minDistSq;
        bestCandidate = candidate;
      }
    }
    if (!bestCandidate || bestMinDistSq < MIN_SEED_DISTANCE_SQ) break;
    seeds.push({ r: bestCandidate.r, g: bestCandidate.g, b: bestCandidate.b, a: 255 });
  }

  const hexPalette = seeds.map(
    (s) => '#' + [s.r, s.g, s.b].map((v) => v.toString(16).padStart(2, '0')).join(''),
  );
  if (hasTransparent) seeds.push({ r: 0, g: 0, b: 0, a: 0 });
  return { palette: seeds, opaqueCount, hexPalette };
}

export function traceArtworkCanvasToSvg(preparedCanvas, opts) {
  if (typeof window.ImageTracer === 'undefined') {
    throw new Error('Local ImageTracer library failed to load.');
  }
  const { width, height } = computeDownscaleSize(
    preparedCanvas.width,
    preparedCanvas.height,
    Number(opts.maxPx) || 640,
  );
  const work = document.createElement('canvas');
  work.width = width;
  work.height = height;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(preparedCanvas, 0, 0, width, height);
  const imgData = ctx.getImageData(0, 0, width, height);

  if (opts.clearBg !== false) {
    floodClearBackground(imgData, Number(opts.bgTolerance ?? 12));
  }

  const maxColors = Math.max(2, Math.min(8, Number(opts.colors) || 6));
  const { palette, opaqueCount, hexPalette } = buildTracePalette(imgData, maxColors);
  if (opaqueCount === 0) {
    return {
      svg: `<svg viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg"></svg>`,
      pathCount: 0,
      colors: [],
      width,
      height,
    };
  }

  const simplify = Number(opts.simplify ?? 3);
  const rawSvg = window.ImageTracer.imagedataToSVG(imgData, {
    numberofcolors: maxColors,
    ltres: simplify,
    qtres: simplify,
    pathomit: Number(opts.speckle ?? 32),
    roundcoords: Number(opts.precision ?? 2),
    colorquantcycles: 3,
    strokewidth: 0,
    viewbox: true,
    pal: palette,
  });

  const cleanSvg = stripTransparentPaths(rawSvg);
  const pathCount = (cleanSvg.match(/<path\b/gi) || []).length;
  return {
    svg: cleanSvg,
    pathCount,
    colors: hexPalette,
    width,
    height,
  };
}

/* ---- Stage 03: Deterministic Procedural Texture Swatch Generator ---- */

export function renderTextureSwatch(canvas, cfg, size = 512) {
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  if (cfg.customImage) {
    ctx.drawImage(cfg.customImage, 0, 0, size, size);
    return canvas;
  }

  if (!cfg.transparent) {
    ctx.fillStyle = cfg.bg || '#fff700';
    ctx.fillRect(0, 0, size, size);
  }

  const rng = mulberry32(Number(cfg.seed) || 101);
  const spacing = Math.max(10, Number(cfg.spacing) || 28);
  const scaleRatio = Math.max(0.08, Math.min(0.95, (Number(cfg.size) || 42) / 100));
  const angleRad = ((Number(cfg.angle) || 0) * Math.PI) / 180;
  const jitter = (Number(cfg.jitter) || 0) / 100;

  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.rotate(angleRad);
  ctx.fillStyle = cfg.fg || '#111111';
  ctx.strokeStyle = cfg.fg || '#111111';

  const span = size * 0.85;

  if (cfg.pattern === 'rings') {
    const lineW = Math.max(1.5, spacing * scaleRatio * 0.45);
    ctx.lineWidth = lineW;
    for (let r = spacing * 0.5; r < size * 0.9; r += spacing) {
      const j = (rng() - 0.5) * spacing * jitter;
      ctx.beginPath();
      ctx.arc(j, -j, Math.max(2, r), 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (cfg.pattern === 'stripes') {
    const barW = Math.max(1.5, spacing * scaleRatio);
    for (let x = -span; x <= span; x += spacing) {
      const j = (rng() - 0.5) * spacing * jitter;
      ctx.fillRect(x + j - barW / 2, -span, barW, span * 2);
    }
  } else if (cfg.pattern === 'grid' || cfg.pattern === 'crosshatch') {
    const strokeW = Math.max(1, spacing * scaleRatio * 0.35);
    ctx.lineWidth = strokeW;
    ctx.beginPath();
    for (let x = -span; x <= span; x += spacing) {
      const j = (rng() - 0.5) * spacing * jitter;
      ctx.moveTo(x + j, -span);
      ctx.lineTo(x + j, span);
    }
    for (let y = -span; y <= span; y += spacing) {
      const j = (rng() - 0.5) * spacing * jitter;
      ctx.moveTo(-span, y + j);
      ctx.lineTo(span, y + j);
    }
    if (cfg.pattern === 'crosshatch') {
      for (let d = -span * 2; d <= span * 2; d += spacing * 1.414) {
        ctx.moveTo(d, -span);
        ctx.lineTo(d + span * 2, span);
      }
    }
    ctx.stroke();
  } else if (cfg.pattern === 'checker') {
    const cell = spacing * scaleRatio;
    let row = 0;
    for (let y = -span; y <= span; y += spacing, row++) {
      let col = 0;
      for (let x = -span; x <= span; x += spacing, col++) {
        if ((row + col) % 2 !== 0) continue;
        const jx = (rng() - 0.5) * spacing * jitter;
        const jy = (rng() - 0.5) * spacing * jitter;
        ctx.fillRect(x + jx - cell / 2, y + jy - cell / 2, cell, cell);
      }
    }
  } else if (cfg.pattern === 'stipple') {
    const count = Math.round(((span * 2) / spacing) ** 2 * 1.35);
    const maxR = Math.max(1.5, spacing * scaleRatio * 0.38);
    for (let i = 0; i < count; i++) {
      const x = (rng() * 2 - 1) * span;
      const y = (rng() * 2 - 1) * span;
      const r = maxR * (0.45 + rng() * 0.65);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // Default: halftone dots
    const radius = Math.max(1.5, (spacing * scaleRatio) / 2);
    let row = 0;
    for (let y = -span; y <= span; y += spacing, row++) {
      const offset = row % 2 === 0 ? 0 : spacing * 0.5;
      for (let x = -span; x <= span; x += spacing) {
        const jx = (rng() - 0.5) * spacing * jitter;
        const jy = (rng() - 0.5) * spacing * jitter;
        ctx.beginPath();
        ctx.arc(x + offset + jx, y + jy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.restore();
  return canvas;
}

/* ---- Stage 05: Real Local MindAR Target Quality & Feature Point Analyzer ---- */

export function analyzeMindArTarget(preparedCanvas) {
  const maxDim = 256;
  const { width, height } = computeDownscaleSize(preparedCanvas.width, preparedCanvas.height, maxDim);
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(preparedCanvas, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);

  const gray = new Float32Array(width * height);
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < gray.length; i++) {
    const o = i * 4;
    const lum = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
    gray[i] = lum;
    sum += lum;
    sumSq += lum * lum;
  }
  const mean = sum / gray.length;
  const stdDev = Math.sqrt(Math.max(0, sumSq / gray.length - mean * mean));
  const contrastPct = Math.min(100, Math.round((stdDev / 72) * 100));

  // Sobel derivatives + Harris corner response (det - k * trace^2)
  const gx = new Float32Array(width * height);
  const gy = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      gx[idx] =
        -gray[idx - width - 1] + gray[idx - width + 1] -
        2 * gray[idx - 1] + 2 * gray[idx + 1] -
        gray[idx + width - 1] + gray[idx + width + 1];
      gy[idx] =
        -gray[idx - width - 1] - 2 * gray[idx - width] - gray[idx - width + 1] +
        gray[idx + width - 1] + 2 * gray[idx + width] + gray[idx + width + 1];
    }
  }

  const response = new Float32Array(width * height);
  let maxResp = 0;
  const k = 0.05;
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const i = (y + dy) * width + (x + dx);
          sxx += gx[i] * gx[i];
          syy += gy[i] * gy[i];
          sxy += gx[i] * gy[i];
        }
      }
      const det = sxx * syy - sxy * sxy;
      const trace = sxx + syy;
      const r = det - k * trace * trace;
      if (r > 0) {
        response[y * width + x] = r;
        if (r > maxResp) maxResp = r;
      }
    }
  }

  const threshold = Math.max(1e6, maxResp * 0.012);
  const rawPoints = [];
  const step = 4;
  for (let y = 4; y < height - 4; y += step) {
    for (let x = 4; x < width - 4; x += step) {
      let best = 0;
      let bx = x;
      let by = y;
      for (let dy = 0; dy < step; dy++) {
        for (let dx = 0; dx < step; dx++) {
          const val = response[(y + dy) * width + (x + dx)];
          if (val > best) {
            best = val;
            bx = x + dx;
            by = y + dy;
          }
        }
      }
      if (best >= threshold) {
        rawPoints.push({ x: bx / width, y: by / height, strength: best / (maxResp || 1) });
      }
    }
  }

  rawPoints.sort((a, b) => b.strength - a.strength);
  const points = rawPoints.slice(0, 220);

  // Quadrant distribution balance
  const quads = [0, 0, 0, 0];
  for (const p of points) {
    const q = (p.y >= 0.5 ? 2 : 0) + (p.x >= 0.5 ? 1 : 0);
    quads[q]++;
  }
  const maxQ = Math.max(1, ...quads);
  const minQ = Math.min(...quads);
  const balancePct = points.length > 0 ? Math.round((minQ / maxQ) * 100) : 0;

  const densityScore = Math.min(100, Math.round((points.length / 90) * 100));
  const score = Math.round(densityScore * 0.5 + contrastPct * 0.3 + balancePct * 0.2);

  const warnings = [];
  if (points.length < 35) warnings.push('Low keypoint count — add sharper edges or asymmetric detail.');
  if (contrastPct < 35) warnings.push('Low tonal contrast — increase contrast before printing.');
  if (balancePct < 25) warnings.push('Features cluster in one corner — spread detail across all quadrants.');
  if (preparedCanvas.width < 480 || preparedCanvas.height < 480) {
    warnings.push('Target resolution under 480 px — print target may blur.');
  }

  return {
    score,
    grade: score >= 75 ? 'Strong' : score >= 50 ? 'Usable' : 'Weak',
    keypointCount: points.length,
    contrastPct,
    balancePct,
    quads,
    points,
    warnings,
  };
}

export function renderMindArFeaturesPreview(targetCanvas, preparedCanvas, analysis) {
  const w = preparedCanvas.width;
  const h = preparedCanvas.height;
  targetCanvas.width = w;
  targetCanvas.height = h;
  const ctx = targetCanvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(preparedCanvas, 0, 0);

  // Subtle quadrant grid
  ctx.save();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(w / 2, 0);
  ctx.lineTo(w / 2, h);
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Feature keypoints
  const rBase = Math.max(3, Math.round(Math.min(w, h) / 135));
  for (const pt of analysis.points) {
    const px = pt.x * w;
    const py = pt.y * h;
    const r = rBase + pt.strength * rBase * 1.1;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 247, 0, 0.88)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#000000';
    ctx.stroke();
  }

  // Top-left estimated artwork feature heuristic badge (never claims MindAR compiler output)
  const tag = `EST. ARTWORK FEATURES ${analysis.score}/100 (${analysis.grade.toUpperCase()}) · ${analysis.keypointCount} CORNERS · HEURISTIC ONLY`;
  ctx.font = `700 ${Math.max(11, Math.round(w / 56))}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  const tw = ctx.measureText(tag).width;
  const bh = Math.max(22, Math.round(w / 32));
  ctx.fillStyle = '#000000';
  ctx.fillRect(14, 14, tw + 16, bh);
  ctx.fillStyle = '#fff700';
  ctx.textBaseline = 'middle';
  ctx.fillText(tag, 22, 14 + bh / 2);
  ctx.restore();
}
