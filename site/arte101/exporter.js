/**
 * Offline local MindAR static bundle exporter using vendored JSZip.
 * Strictly local downloads: no publishing, no remote calls, no email intake.
 */

export function sanitizeSlug(raw) {
  const clean = String(raw || 'arte101-mindar-piece')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'arte101-mindar-piece';
}

function animatedMediaExtension(file) {
  const named = file?.name?.match(/\.(gif|mp4|webm|mov|m4v|ogg|ogv)$/i)?.[1]?.toLowerCase();
  if (named) return named;
  const mimeExtensions = {
    'image/gif':'gif',
    'video/mp4':'mp4',
    'video/webm':'webm',
    'video/quicktime':'mov',
    'video/x-m4v':'m4v',
    'video/ogg':'ogv',
    'audio/ogg':'ogg',
  };
  return mimeExtensions[file?.type] || null;
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function triggerDataUrlDownload(dataUrl, filename) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not encode PNG canvas.'));
    }, 'image/png');
  });
}

export function buildProjectManifest(ctx) {
  const { settings, budget, traceInfo, stats3d, mindAnalysis, mindFile, animatedMedia, layerTextureAssignments = {}, layerVisibility = {}, layers = [] } = ctx;
  const mediaExtension = animatedMediaExtension(animatedMedia?.file);
  return {
    schema: 'rgvxr.arte101.mindar.v1',
    createdAt: new Date().toISOString(),
    title: settings.expTitle || 'Arte 101 Piece',
    slug: sanitizeSlug(settings.expSlug),
    trackingMode: 'mindar-image',
    trackingNote: 'MindAR image tracking is the only AR tracking mode. The launch link opens the viewer only.',
    launchLink: {
      url: settings.expLaunchUrl || '',
      role: 'open-experience-only',
      tracksSurface: false,
    },
    target: {
      artworkPath: 'assets/artwork.png',
      printWidthMm: Number(settings.artWidthMm) || 150,
      quietMarginPct: Number(settings.artMarginPct) || 6,
      compiledMindPath: mindFile ? 'assets/targets.mind' : null,
      compiledMindAttached: Boolean(mindFile),
      compiledMindBytes: mindFile ? mindFile.size : 0,
      estimatedArtworkFeatures: mindAnalysis
        ? {
            source: 'local-harris-heuristic-not-mindar-compiler',
            score: mindAnalysis.score,
            grade: mindAnalysis.grade,
            cornerCount: mindAnalysis.keypointCount,
            contrastPct: mindAnalysis.contrastPct,
            balancePct: mindAnalysis.balancePct,
            warnings: mindAnalysis.warnings,
          }
        : null,
    },
    model: {
      glbPath: 'assets/model.glb',
      tracedSvgPath: settings.expIncludeSvg ? 'assets/traced.svg' : null,
      meshes: stats3d.meshes,
      vertices: stats3d.vertices,
      triangles: stats3d.triangles,
      extrudeDepth: Number(settings.extDepth),
      curveSegments: Number(settings.extCurveSegs),
      transform: {
        scale: Number(settings.mindScale),
        offsetZ: Number(settings.mindOffsetZ),
        pitchDeg: Number(settings.mindTiltX),
      },
    },
    textures: {
      mode: settings.extTexMode,
      layerGrouping: settings.extLayerMode || 'color',
      cycleIntervalSec: Number(settings.mindCycleSec),
      layerAssignments: layers.map((layer, index) => ({
        id: layer.id,
        name: layer.name || `Layer ${index + 1}`,
        color: `#${layer.colorHex}`,
        texture: layerTextureAssignments[layer.id] ?? settings.extTexMode,
        visible: layerVisibility[layer.id] !== false,
      })),
      animatedMedia: animatedMedia && mediaExtension
        ? { path: `assets/animated-texture.${mediaExtension}`, kind: animatedMedia.kind, sourceName: animatedMedia.file.name, glbBehavior: 'current-frame-snapshot' }
        : null,
      swatches: settings.expIncludeSwatches
        ? ['assets/swatch-1.png', 'assets/swatch-2.png', 'assets/swatch-3.png']
        : [],
    },
    budgetLimits: {
      maxColors: budget.max_colors,
      maxPaths: budget.max_paths,
      maxMeshes: budget.max_meshes,
      maxVertices: budget.max_vertices,
      maxGlbMb: budget.max_glb_mb,
      observedPaths: traceInfo?.pathCount ?? 0,
    },
  };
}

function buildMindArPlayerScaffold(manifest) {
  const title = String(manifest.title || 'Arte 101 Piece').replace(/[<>&"]/g, '');
  const hasMind = Boolean(manifest.target.compiledMindAttached);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Project Assets Bundle (MindAR Runtime Pending)</title>
<style>
  html, body { margin: 0; height: 100%; background: #f2f2f2; color: #000; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  main { max-width: 680px; margin: 0 auto; padding: 32px 20px; display: grid; gap: 16px; }
  .card { background: #fff; border: 2px solid #000; padding: 20px; box-shadow: 8px 8px 0 #000; }
  h1 { margin: 0 0 8px; font-size: 20px; text-transform: uppercase; }
  p { margin: 0 0 10px; font-size: 13px; line-height: 1.5; }
  code { background: #f2f2f2; padding: 2px 5px; }
  img { max-width: 100%; border: 2px solid #000; display: block; }
  .badge { display: inline-block; padding: 4px 8px; background: #fff700; color: #000; border: 1.5px solid #000; font-size: 11px; font-weight: 700; text-transform: uppercase; }
</style>
</head>
<body>
<main>
  <div class="card">
    <span class="badge">Incomplete AR Bundle · MindAR Runtime Pending</span>
    <h1>${title}</h1>
    <p>This is an offline project-assets bundle exported from Arte 101 Guided Studio. It is <strong>not</strong> a runnable AR player yet.</p>
    <p><strong>Compiled target (.mind):</strong> ${hasMind ? 'Included at <code>assets/targets.mind</code>.' : 'Missing — compile <code>assets/artwork.png</code> with MindAR compiler and save as <code>assets/targets.mind</code>.'}</p>
    <p><strong>Missing AR runtime:</strong> Add local <code>vendor/mindar-image-three.prod.js</code> and wire your player before live phone tracking (no CDN script is embedded).</p>
    <p><strong>Included assets:</strong> <code>assets/model.glb</code>, <code>assets/artwork.png</code>, <code>project.json</code>.</p>
  </div>
  <img src="./assets/artwork.png" alt="Printed MindAR image target artwork">
</main>
</body>
</html>
`;
}

function buildReadmeTxt(manifest) {
  return [
    `${manifest.title} — Arte 101 Local Project Assets Bundle (Incomplete AR Runtime)`,
    '===============================================================================',
    '',
    'STATUS: PROJECT ASSETS BUNDLE ONLY — NOT A RUNNABLE MINDAR AR PLAYER YET.',
    'Tracking mode: MindAR Image Target ONLY (no AR.js markers, no QR pose tracking).',
    'Share link rule: The optional URL opens the viewer only. The studio does not generate a QR code.',
    '',
    'Files in this bundle:',
    '- project.json        Full project manifest and budget metadata',
    '- index.html          Bundle summary & placeholder scaffold (not runnable AR)',
    '- assets/artwork.png  Prepared print target image',
    '- assets/model.glb    Extruded 3D GLB model',
    manifest.model.tracedSvgPath ? '- assets/traced.svg   Multi-color traced outline SVG' : '',
    manifest.textures.swatches.length ? '- assets/swatch-1..3.png Procedural texture swatches' : '',
    manifest.textures.animatedMedia
      ? `- ${manifest.textures.animatedMedia.path} Animated source media; GLB stores one frame only`
      : '',
    manifest.target.compiledMindAttached
      ? '- assets/targets.mind Attached MindAR compiled target'
      : '- assets/targets.mind (MISSING — compile artwork.png with MindAR compiler)',
    '',
    'To make this runnable on a phone:',
    '1. Compile assets/artwork.png into assets/targets.mind using MindAR.',
    '2. Add a local vendored MindAR Three.js runtime (vendor/mindar-image-three.prod.js).',
    '3. Serve over localhost or HTTPS (e.g. node run.mjs).',
    '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function exportLocalZipBundle(ctx) {
  if (typeof window.JSZip === 'undefined') {
    throw new Error('Local JSZip library failed to load.');
  }
  const { preparedCanvas, swatchCanvases, tracedSvg, glbBuffer, mindFile, settings, animatedMedia, budget } = ctx;
  const manifest = buildProjectManifest(ctx);
  const slug = manifest.slug;
  const zip = new window.JSZip();
  const root = zip.folder(slug);
  const maxZipBytes = (budget?.max_ar_zip_mb || 25) * 1024 * 1024;
  let uncompressedBytes = 0;
  const addFile = (folder, name, data) => {
    const bytes = data instanceof Blob
      ? data.size
      : typeof data === 'string'
        ? new TextEncoder().encode(data).byteLength
        : data?.byteLength || 0;
    uncompressedBytes += bytes;
    if (uncompressedBytes + 64 * 1024 > maxZipBytes) {
      throw new Error(`Project files exceed the ${budget?.max_ar_zip_mb || 25} MB ZIP limit. Reduce media or texture sizes.`);
    }
    folder.file(name, data);
  };

  addFile(root, 'project.json', JSON.stringify(manifest, null, 2));
  addFile(root, 'index.html', buildMindArPlayerScaffold(manifest));
  addFile(root, 'README.txt', buildReadmeTxt(manifest));

  const assets = root.folder('assets');
  const artBlob = await canvasToPngBlob(preparedCanvas);
  addFile(assets, 'artwork.png', artBlob);

  if (settings.expIncludeSvg && tracedSvg) {
    addFile(assets, 'traced.svg', tracedSvg);
  }
  if (glbBuffer) {
    addFile(assets, 'model.glb', glbBuffer);
  }
  if (settings.expIncludeSwatches && Array.isArray(swatchCanvases)) {
    for (let i = 0; i < swatchCanvases.length; i++) {
      const blob = await canvasToPngBlob(swatchCanvases[i]);
      addFile(assets, `swatch-${i + 1}.png`, blob);
    }
  }
  if (manifest.textures.animatedMedia && animatedMedia?.file) {
    addFile(assets, `animated-texture.${manifest.textures.animatedMedia.path.split('.').pop()}`, animatedMedia.file);
  }
  if (mindFile && mindFile.buffer) {
    addFile(assets, 'targets.mind', mindFile.buffer);
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const zipName = `${slug}-assets-bundle.zip`;
  triggerBlobDownload(zipBlob, zipName);
  return { filename: zipName, bytes: zipBlob.size, manifest };
}
