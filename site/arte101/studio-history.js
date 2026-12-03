export const STUDIO_STAGES = [
  { id: 1, title: 'Artwork', detail: 'Import, sketch, or prepare the source image.' },
  { id: 2, title: 'Outline trace', detail: 'Turn the artwork into editable vector paths.' },
  { id: 3, title: 'Texture swatches', detail: 'Create surface patterns for the 3D faces.' },
  { id: 4, title: 'Extrude 3D', detail: 'Give the traced shapes depth and material.' },
  { id: 5, title: 'MindAR target', detail: 'Inspect image detail and prepare the target step.' },
  { id: 6, title: 'Export assets', detail: 'Download the files for the next pipeline step.' },
];

export const STUDIO_HISTORY_KEY = 'rgvxr.arte101.history.v1';

function cleanHistory(value) {
  if (!value || typeof value !== 'object') return emptyHistory();
  const validStages = new Set(STUDIO_STAGES.map(({ id }) => id));
  return {
    version: 1,
    currentStage: validStages.has(Number(value.currentStage)) ? Number(value.currentStage) : 1,
    completedStages: Array.isArray(value.completedStages)
      ? [...new Set(value.completedStages.map(Number).filter((stage) => validStages.has(stage)))].sort((a, b) => a - b)
      : [],
    events: Array.isArray(value.events)
      ? value.events.slice(0, 16).filter((event) => validStages.has(Number(event.stage)) && ['opened', 'completed'].includes(event.type))
        .map((event) => ({ stage: Number(event.stage), type: event.type, at: String(event.at || '') }))
      : [],
    lastActiveAt: typeof value.lastActiveAt === 'string' ? value.lastActiveAt : '',
  };
}

function emptyHistory() {
  return { version: 1, currentStage: 1, completedStages: [], events: [], lastActiveAt: '' };
}

export function readStudioHistory() {
  try {
    return cleanHistory(JSON.parse(localStorage.getItem(STUDIO_HISTORY_KEY) || 'null'));
  } catch {
    return emptyHistory();
  }
}

function writeHistory(history) {
  try {
    localStorage.setItem(STUDIO_HISTORY_KEY, JSON.stringify(cleanHistory(history)));
  } catch {
    // The studio stays usable if browser storage is disabled or full.
  }
}

function appendEvent(history, stage, type) {
  const lastEvent = history.events[0];
  if (type === 'opened' && lastEvent?.type === type && lastEvent.stage === stage) return history;
  return {
    ...history,
    events: [{ stage, type, at: new Date().toISOString() }, ...history.events].slice(0, 16),
    lastActiveAt: new Date().toISOString(),
  };
}

export function recordStudioStage(stageValue) {
  const stage = Number(stageValue);
  if (!STUDIO_STAGES.some((item) => item.id === stage)) return;
  const history = readStudioHistory();
  writeHistory(appendEvent({ ...history, currentStage: stage }, stage, 'opened'));
}

export function recordStudioCompletion(stageValue) {
  const stage = Number(stageValue);
  if (!STUDIO_STAGES.some((item) => item.id === stage)) return;
  const history = readStudioHistory();
  const completedStages = [...new Set([...history.completedStages, stage])].sort((a, b) => a - b);
  writeHistory(appendEvent({ ...history, currentStage: stage, completedStages }, stage, 'completed'));
}

export function clearStudioHistory() {
  try {
    localStorage.removeItem(STUDIO_HISTORY_KEY);
  } catch {
    // Keep the clear action safe when browser storage is unavailable.
  }
}
