import { clearStudioHistory, readStudioHistory, STUDIO_HISTORY_KEY, STUDIO_STAGES } from './arte101/studio-history.js';

const stageList = document.getElementById('stageList');
const continueButton = document.getElementById('continueButton');
const continueLabel = continueButton.querySelector('.continue-label');
const historyContent = document.getElementById('historyContent');
const clearButton = document.getElementById('clearHistory');

function makeStageLinks(history) {
  stageList.replaceChildren();
  for (const stage of STUDIO_STAGES) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'stage-link';
    link.href = `arte101/#stage-${stage.id}`;
    if (history.completedStages.includes(stage.id)) link.classList.add('is-complete');
    link.setAttribute('aria-label', `Open step ${stage.id}: ${stage.title}`);

    const number = document.createElement('span');
    number.className = 'stage-number';
    number.textContent = String(stage.id).padStart(2, '0');
    const copy = document.createElement('span');
    copy.className = 'stage-copy';
    const title = document.createElement('strong');
    title.textContent = stage.title;
    const detail = document.createElement('span');
    detail.textContent = stage.detail;
    copy.append(title, detail);
    const arrow = document.createElement('span');
    arrow.className = 'stage-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '→';
    link.append(number, copy, arrow);
    item.append(link);
    stageList.append(item);
  }
}

function formatTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Saved';
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);
}

function renderHistory() {
  const history = readStudioHistory();
  const stage = STUDIO_STAGES.find((item) => item.id === history.currentStage) || STUDIO_STAGES[0];
  continueButton.href = `arte101/#stage-${stage.id}`;
  continueLabel.textContent = history.events.length
    ? `Continue · ${String(stage.id).padStart(2, '0')} ${stage.title}`
    : 'Start the studio';
  continueButton.setAttribute('aria-label', `${continueLabel.textContent}`);
  makeStageLinks(history);
  historyContent.replaceChildren();
  clearButton.hidden = history.events.length === 0;

  if (history.events.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = 'Your recent steps will appear here after you enter the studio.';
    historyContent.append(empty);
    return;
  }

  const current = document.createElement('div');
  current.className = 'history-now';
  const eyebrow = document.createElement('span');
  eyebrow.textContent = 'Continue from';
  const title = document.createElement('strong');
  title.textContent = `${String(stage.id).padStart(2, '0')} · ${stage.title}`;
  current.append(eyebrow, title);
  const progress = document.createElement('p');
  progress.className = 'history-progress';
  progress.textContent = `${history.completedStages.length} of ${STUDIO_STAGES.length} activities complete`;
  historyContent.append(current, progress);

  const list = document.createElement('ol');
  list.className = 'history-events';
  list.setAttribute('aria-label', 'Recent studio activity');
  for (const event of history.events.slice(0, 5)) {
    const visited = STUDIO_STAGES.find((item) => item.id === event.stage) || STUDIO_STAGES[0];
    const row = document.createElement('li');
    row.className = 'history-event';
    const label = document.createElement('span');
    label.textContent = `${event.type === 'completed' ? 'Completed' : 'Opened'} · ${visited.title}`;
    const time = document.createElement('time');
    time.dateTime = event.at;
    time.textContent = formatTime(event.at);
    row.append(label, time);
    list.append(row);
  }
  historyContent.append(list);
}

clearButton.addEventListener('click', () => {
  clearStudioHistory();
  renderHistory();
});

window.addEventListener('storage', (event) => {
  if (event.key === STUDIO_HISTORY_KEY) renderHistory();
});

renderHistory();
