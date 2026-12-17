import { currentLive, TELEMETRY_EVENT } from '/efficiency-ui.js';
import { delayText, liveFlightKey, oooiTimes } from '/live-ui.js';
import { checkOooiChecklistPrerequisites } from '/checklist-ui.js';
import { createDetectionLog } from '/oooi-diagnostics.js';

const $ = id => document.getElementById(id);
const dialog = $('oooi-dialog'), progress = $('oooi-progress'), delta = $('oooi-delta'), warnBox = $('oooi-checklist-warning');
const duration = 5000;
const warningDuration = 7000;
const seen = new Set();
const queue = [];
let detectionLog = createDetectionLog();
$('oooi-export').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(detectionLog.entries, null, 2)], { type: 'application/json' }));
  link.download = 'akiefb-oooi.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
let flightId = null, flightKey = null, times = [], showing = false, timer, animation;

// Both source clocks are retained when the user changes the displayed record time.
const identity = (event, record) => event + ':' + record.simTimeSec + ':' + record.realUnix;

function showNext() {
  if (showing || !queue.length || document.hidden) return;
  showing = true;
  const { event, label, actual, difference } = queue.shift();
  $('oooi-title').textContent = label + ' Detected';
  $('oooi-actual').textContent = Number.isFinite(actual) ? new Date(actual * 1000).toISOString().slice(11, 19) + 'Z' : '—';
  delta.textContent = delayText(difference);
  delta.dataset.sign = Math.abs(difference) >= 30 ? (difference > 0 ? 'early' : 'late') : '';

  const check = checkOooiChecklistPrerequisites(event);
  if (check.incomplete) {
    dialog.dataset.checklistWarning = 'true';
    if (warnBox) {
      warnBox.replaceChildren(...check.messages.map(msg => {
        const line = document.createElement('p');
        line.textContent = `⚠ ${msg}`;
        return line;
      }));
      warnBox.hidden = false;
    }
  } else {
    delete dialog.dataset.checklistWarning;
    if (warnBox) {
      warnBox.replaceChildren();
      warnBox.hidden = true;
    }
  }

  const displayMs = check.incomplete ? warningDuration : duration;
  dialog.showModal();
  animation = progress.animate?.([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: displayMs, fill: 'forwards' });
  timer = setTimeout(() => dialog.close(), displayMs);
}

function observe() {
  const { snapshot, fresh } = currentLive();
  if (!flightId || snapshot?.flightId !== flightId || snapshot.live?.flightKey !== flightKey) return;
  const reason = detectionLog.observe(snapshot, fresh, performance.now());
  if (reason) {
    $('oooi-detection').textContent = reason;
    $('oooi-export').disabled = false;
  }
  for (const [label, event, scheduled] of times) {
    const record = snapshot.live.events[event];
    if (!record) continue;
    const id = identity(event, record);
    if (seen.has(id)) continue;
    seen.add(id);
    if (document.hidden) continue;
    const actual = record.unix;
    const difference = Number.isFinite(scheduled) && Number.isFinite(actual) ? scheduled - actual : null;
    queue.push({ event, label, actual, difference });
  }
  showNext();
}

function clearNotices() {
  queue.length = 0;
  if (dialog.open) dialog.close();
}

export function setOooiFlight(flight, seenEvents = {}) {
  if (flightId !== (flight?.id ?? null)) {
    detectionLog = createDetectionLog();
    $('oooi-export').disabled = true;
    $('oooi-detection').textContent = flight ? 'Waiting for live telemetry' : 'No active flight';
  }
  clearNotices();
  seen.clear();
  flightId = flight?.id ?? null;
  flightKey = flight ? liveFlightKey(flight.plan) : null;
  times = flight ? oooiTimes(flight.plan) : [];
  for (const [, event] of times) if (seenEvents[event]) seen.add(identity(event, seenEvents[event]));
  observe();
}

dialog.addEventListener('close', () => {
  clearTimeout(timer);
  animation?.cancel();
  showing = false;
  showNext();
});

dialog.addEventListener('click', event => {
  if (event.target !== dialog) return;
  const { top, right, bottom, left } = dialog.getBoundingClientRect();
  if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) dialog.close();
});

document.addEventListener(TELEMETRY_EVENT, observe);
document.addEventListener('visibilitychange', () => { if (document.hidden) clearNotices(); });
