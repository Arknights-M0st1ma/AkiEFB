// DASH Crew card: names come from the AkiEFB service so the iPad and the PC show the same crew.
const $ = id => document.getElementById(id);
const CACHE_KEY = 'akiefb-crew';
const SEATS = [
  { key: 'captain', role: 'CAPT', input: 'crew-captain' },
  { key: 'firstOfficer', role: 'FO', input: 'crew-first-officer' },
  { key: 'relief', role: 'REL', input: 'crew-relief' },
];

let crew = null;
let saving = false;
let edited = false;

function readCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(CACHE_KEY));
    return saved && typeof saved === 'object' ? saved : null;
  } catch {
    return null;
  }
}

function writeCache(value) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(value)); } catch { /* Private mode: the service still has the names. */ }
}

function row(name, role) {
  const element = document.createElement('div');
  element.className = 'crew-row';
  const span = document.createElement('span');
  span.textContent = name;
  const small = document.createElement('small');
  small.textContent = role;
  element.append(document.createElement('i'), span, small);
  return element;
}

function render() {
  if (!crew) return;
  const rows = SEATS.filter(seat => crew[seat.key]).map(seat => row(crew[seat.key], seat.role));
  if (!rows.length) {
    const empty = row('Add crew names', '');
    empty.classList.add('crew-empty');
    rows.push(empty);
  }
  $('crew-rows').replaceChildren(...rows);
}

function accept(value) {
  if (!value || typeof value !== 'object') return;
  crew = Object.fromEntries(SEATS.map(seat => [seat.key, typeof value[seat.key] === 'string' ? value[seat.key] : '']));
  writeCache(crew);
  render();
}

async function request(method, body) {
  const response = await fetch('/api/crew', {
    method, cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result;
}

async function refresh() {
  try {
    accept((await request('GET')).crew);
  } catch {
    // Keep the cached or built-in names when the service is unreachable.
  }
}

function fill() {
  for (const seat of SEATS) $(seat.input).value = crew?.[seat.key] ?? '';
  $('crew-message').textContent = '';
}

async function save(body) {
  if (saving) return;
  saving = true;
  const buttons = $('crew-form').querySelectorAll('button');
  for (const button of buttons) button.disabled = true;
  $('crew-message').textContent = 'Saving…';
  try {
    accept((await request('POST', body)).crew);
    $('crew-dialog').close();
  } catch (error) {
    $('crew-message').textContent = error.message === 'Failed to fetch' ? 'Cannot connect to the EFB service. The names were not saved.' : error.message;
  } finally {
    saving = false;
    for (const button of buttons) button.disabled = false;
  }
}

$('crew-open').onclick = () => {
  fill();
  edited = false;
  $('crew-dialog').showModal();
  // Show names saved from another device, unless the pilot has started typing.
  refresh().then(() => { if (!saving && !edited && $('crew-dialog').open) fill(); });
};
$('crew-form').addEventListener('input', () => { edited = true; });
$('crew-close').onclick = () => $('crew-dialog').close();
$('crew-form').onsubmit = event => {
  event.preventDefault();
  save({ crew: Object.fromEntries(SEATS.map(seat => [seat.key, $(seat.input).value])) });
};
$('crew-reset').onclick = () => save({ reset: true });

crew = readCache();
render();
refresh();
// Another device may have changed the names.
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
