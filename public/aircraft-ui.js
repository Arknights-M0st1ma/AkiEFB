import { currentLive } from '/efficiency-ui.js';

const $ = id => document.getElementById(id);
const label = id => id.replaceAll('_', ' ').replace(/(\d)min\b/u, '$1 min').replace(/^./u, char => char.toUpperCase());
const programBanks = [
  ['Departure', [
    'refuelling', 'boarding_started', 'cabin_check', 'cabin_conduct', 'captain_welcome',
    'doors_closed', 'pushback_started', 'seat_upgrade', 'departure_welcome', 'safety_demo',
    'turbulence_safety', 'business_class_reminder', 'pre_takeoff', 'takeoff_announce',
  ]],
  ['In flight', ['after_takeoff', 'seatbelt_off', 'cruise_cabin', 'turbulence', 'retail_promotion', 'aeroflot_bonus']],
  ['Arrival', [
    'arrival_briefing', 'arrival_30min', 'arrival_25min', 'arrival_10min', 'cabin_prepare_landing',
    'landing_seatbelt', 'final_approach', 'landing_imminent', 'landed', 'taxi_hold', 'taxi_reminder',
    'gate_occupied', 'gate_arrival', 'deboarding',
  ]],
];
const bankFor = new Map(programBanks.flatMap(([name, ids]) => ids.map(id => [id, name])));

let cabin, loading = false, sending = false, revision = 0;
const packSelect = $('cabin-pack');
const startButton = $('cabin-start');
const manualButton = $('cabin-manual');
const autoButton = $('cabin-auto');
const stopButton = $('cabin-stop');
const volumeSlider = $('cabin-volume');
const volumeValue = $('cabin-volume-value');
const musicButton = $('cabin-music');
const musicVolumeRow = $('cabin-music-volume-row');
const musicVolumeSlider = $('cabin-music-volume');
const musicVolumeValue = $('cabin-music-volume-value');
const events = $('cabin-events');

function renderKeys(ids) {
  const groups = new Map([...programBanks.map(([name]) => [name, []]), ['Other', []]]);
  for (const id of ids) groups.get(bankFor.get(id) ?? 'Other').push(id);
  events.replaceChildren(...[...groups].filter(([, keys]) => keys.length).map(([name, keys]) => {
    const bank = document.createElement('section');
    bank.className = 'cabin-bank';
    const heading = document.createElement('h2');
    heading.textContent = name;
    const buttons = document.createElement('div');
    buttons.className = 'cabin-keys';
    for (const id of keys) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'cabin-key';
      button.value = id;
      const caption = document.createElement('span');
      caption.className = 'cabin-key-label';
      caption.textContent = label(id);
      const status = document.createElement('small');
      status.hidden = true;
      caption.append(status);
      button.append(caption);
      buttons.append(button);
    }
    bank.append(heading, buttons);
    return bank;
  }));
}

function statusMessage(error) {
  if (error || cabin?.error) return ['error', error || cabin.error];
  if (!cabin) return ['idle', 'Connecting to PC audio…'];
  if (!cabin.pack) return ['idle', 'No matching pack installed · Choose manually'];
  if (!cabin.events.length) return ['error', 'Voice pack files missing'];
  if (cabin.current) return ['active', `On air · ${label(cabin.current)}`];
  if (cabin.music) return ['active', cabin.music === 'boarding' ? 'Boarding music' : 'Arrival music'];
  if (cabin.musicError) return ['error', cabin.musicError];
  if (cabin.flight === 'unloaded') return ['idle', 'Load a flight plan'];
  if (cabin.flight === 'ready') return ['idle', 'Ready to start flight'];
  if (cabin.flight === 'complete') return ['idle', 'Flight complete'];
  return ['idle', currentLive().fresh ? 'PA ready' : 'Waiting for simulator'];
}

function updateStrip(queued) {
  const prevName = $('cabin-prev-name');
  const prevMeta = $('cabin-prev-meta');
  const nowSlot = $('cabin-now-slot');
  const nowName = $('cabin-now-name');
  const nowMeta = $('cabin-now-meta');
  const nextSlot = $('cabin-next-slot');
  const nextName = $('cabin-next-name');
  const nextTrigger = $('cabin-next-trigger');
  if (!prevName || !nowSlot || !nextSlot) return;

  if (cabin?.previous) {
    prevName.textContent = label(cabin.previous);
    prevMeta.textContent = 'Completed';
  } else {
    prevName.textContent = '—';
    prevMeta.textContent = 'None played';
  }

  if (cabin?.current) {
    nowSlot.dataset.state = 'playing';
    nowName.textContent = label(cabin.current);
    nowMeta.textContent = queued.length ? `On air · ${queued.length} queued` : 'On air';
  } else if (cabin?.music) {
    nowSlot.dataset.state = 'music';
    nowName.textContent = cabin.music === 'boarding' ? 'Boarding music' : 'Arrival music';
    nowMeta.textContent = 'Background music';
  } else {
    nowSlot.dataset.state = 'idle';
    nowName.textContent = 'Standby';
    nowMeta.textContent = cabin?.auto ? 'AUTO armed' : 'Manual mode';
  }

  const upcoming = cabin?.next;
  if (upcoming?.id) {
    nextName.textContent = label(upcoming.id);
    if (upcoming.queued) {
      nextSlot.dataset.state = 'queued';
      nextTrigger.textContent = upcoming.trigger || 'Queued · plays next';
    } else if (!cabin?.auto) {
      nextSlot.dataset.state = 'idle';
      nextTrigger.textContent = `${upcoming.trigger} · AUTO off`;
    } else if (cabin?.flight !== 'started') {
      nextSlot.dataset.state = 'idle';
      nextTrigger.textContent = `${upcoming.trigger} · Start flight`;
    } else {
      nextSlot.dataset.state = 'armed';
      nextTrigger.textContent = upcoming.trigger;
    }
  } else {
    nextSlot.dataset.state = 'idle';
    nextName.textContent = cabin?.flight === 'complete' ? 'Flight complete' : '—';
    nextTrigger.textContent = cabin?.flight === 'complete' ? 'All cues played' : 'No automatic cue pending';
  }
}

function updateReadout(error, queued) {
  const [state, message] = statusMessage(error);
  $('cabin-status').dataset.state = state;
  if ($('cabin-state').textContent !== message) $('cabin-state').textContent = message;
  const queue = $('cabin-queue');
  const count = queued.length ? `${queued.length} queued` : '';
  if (queue.textContent !== count) queue.textContent = count;
  queue.hidden = !count;
  updateStrip(queued);
}

function renderCabin(error) {
  if (cabin && !packSelect.options.length) {
    const empty = new Option('Choose a voice pack', '');
    empty.disabled = empty.hidden = true;
    packSelect.replaceChildren(empty, ...cabin.packs.map(pack => new Option(pack.name, pack.id)));
  }
  packSelect.disabled = sending || !cabin;
  if (cabin) {
    packSelect.value = cabin.pack ?? '';
    const label = cabin.packFromOfp ? 'Voice pack · OFP' : 'Voice pack';
    if (packSelect.labels[0].textContent !== label) packSelect.labels[0].textContent = label;
  }
  const ids = cabin?.events ?? [];
  const queued = cabin?.queued ?? [];
  startButton.disabled = sending || cabin?.flight !== 'ready' || !ids.length;
  startButton.textContent = cabin?.flight === 'started' ? 'Flight started'
    : cabin?.flight === 'complete' ? 'Flight complete' : 'Start flight';
  manualButton.disabled = autoButton.disabled = sending || !ids.length;
  manualButton.setAttribute('aria-pressed', String(!cabin?.auto));
  autoButton.setAttribute('aria-pressed', String(!!cabin?.auto));
  stopButton.disabled = sending || !(cabin?.current || queued.length || cabin?.music);
  volumeSlider.disabled = sending || !Number.isInteger(cabin?.volume);
  if (!sending && !volumeSlider.matches(':active') && Number.isInteger(cabin?.volume)) {
    volumeSlider.value = cabin.volume;
    volumeValue.value = cabin.volume + '%';
  }
  // The music controls stay in place and disable themselves for packs without music, so
  // the switchboard never reflows between voice packs.
  const musicAvailable = Boolean(cabin?.available);
  const musicPlaying = Boolean(cabin?.music);
  const musicEnabled = Boolean(cabin?.musicReady ?? (cabin?.flight === 'started' || cabin?.flight === 'complete'));
  musicVolumeRow.hidden = !musicAvailable;
  musicButton.disabled = sending || !musicAvailable || !musicEnabled;
  musicButton.setAttribute('aria-pressed', String(musicPlaying));
  musicButton.dataset.state = musicPlaying ? 'playing' : '';
  musicVolumeSlider.disabled = sending || !musicAvailable || !Number.isInteger(cabin?.musicVolume);
  if (!sending && !musicVolumeSlider.matches(':active') && Number.isInteger(cabin?.musicVolume)) {
    musicVolumeSlider.value = cabin.musicVolume;
    musicVolumeValue.value = cabin.musicVolume + '%';
  }
  updateReadout(error, queued);
  if (ids.join() !== events.dataset.ids) {
    events.dataset.ids = ids.join();
    renderKeys(ids);
  }
  for (const button of events.querySelectorAll('.cabin-key')) {
    button.disabled = sending;
    const state = button.value === cabin?.current ? 'playing' : queued.includes(button.value) ? 'queued' : '';
    if (button.dataset.state !== state) {
      button.dataset.state = state;
      const stateLabel = button.querySelector('small');
      stateLabel.textContent = state === 'playing' ? 'On air' : state === 'queued' ? 'Queued' : '';
      stateLabel.hidden = !state;
    }
  }
}
async function readCabin(body) {
  const response = await fetch('/api/cabin', body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}
async function send(body) {
  if (sending) return;
  sending = true;
  revision++;
  let error;
  renderCabin();
  try { cabin = await readCabin(body); }
  catch (failure) { error = failure.message; }
  finally { sending = false; renderCabin(error); }
}
packSelect.onchange = () => send({ action: 'pack', pack: packSelect.value });
startButton.onclick = () => send({ action: 'start' });
manualButton.onclick = () => { if (cabin?.auto) void send({ action: 'auto', enabled: false }); };
autoButton.onclick = () => { if (!cabin?.auto) void send({ action: 'auto', enabled: true }); };
stopButton.onclick = () => send({ action: 'stop' });
musicButton.onclick = () => send({ action: 'music', enabled: !cabin?.music });
volumeSlider.oninput = () => { volumeValue.value = volumeSlider.value + '%'; };
volumeSlider.onchange = () => send({ action: 'volume', volume: volumeSlider.valueAsNumber });
musicVolumeSlider.oninput = () => { musicVolumeValue.value = musicVolumeSlider.value + '%'; };
musicVolumeSlider.onchange = () => send({ action: 'musicVolume', volume: musicVolumeSlider.valueAsNumber });
events.onclick = event => {
  const button = event.target.closest('.cabin-key');
  if (button) send({ action: 'play', id: button.value });
};

export async function refreshAircraft() {
  if ($('aircraft-view').hidden) return;
  if (loading || sending) return;
  loading = true;
  const expected = revision;
  try {
    const data = await readCabin();
    if (expected === revision) { cabin = data; renderCabin(); }
  } catch {
    if (expected === revision) renderCabin('PC audio unavailable');
  } finally { loading = false; }
}
setInterval(refreshAircraft, 1000);
