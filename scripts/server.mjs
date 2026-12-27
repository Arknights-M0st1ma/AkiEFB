import { createServer } from 'node:http';
import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { readFileSync, unwatchFile, watchFile } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createPlanStore } from '../src/plan-store.mjs';
import { fetchSimBrief, normalizePlanAirline } from '../src/simbrief.mjs';
import { createOfpOriginals } from '../src/ofp-original.mjs';
import { OpsRecorder, matchTouchdownRunway, syncReportOooi } from '../src/ops.mjs';
import { XPlaneService } from '../src/xplane.mjs';
import { MsfsService } from '../src/msfs.mjs';
import { subscribe } from '../src/telemetry-stream.mjs';
import {
  chartProcedureQuery, chartQuery, chartRouteQuery, procedurePreviewQuery, readAirportNavdata, readArrivalNavdata,
  readChartNavdata, readChartProcedures, readChartRoute, readGroundNavdata, readProcedureCatalog,
} from '../src/navdata.mjs';
import { createDepartureData } from '../src/departure-data.mjs';
import { createHoppie } from '../src/hoppie.mjs';
import { Cabin, cabinPackNames, createBridgeAudioPlayer, playOnPc, validBridgeAudioConfig, validCabinVolume } from '../src/cabin.mjs';
import { enrouteAirports } from '../src/enroute-airports.mjs';
import { createWxData } from '../src/wx-data.mjs';
import { createRadarData } from '../src/radar-data.mjs';
import { createVatsimTraffic } from '../src/vatsim-traffic.mjs';
import { createVatsimCtr } from '../src/vatsim-ctr.mjs';
import { parseComFrequency } from '../src/radio-tune.mjs';
import { weatherFetch } from '../src/weather-fetch.mjs';
import { createNavigraph, navigraphCredentials } from '../src/navigraph.mjs';
import { createGroundMap, readProjectLayout } from '../src/ground-map.mjs';
import { createAirportDetail } from '../src/airport-detail.mjs';
import { normalizeCrew, savedCrew } from '../src/crew.mjs';
import { serveManualFile, serveManuals } from '../src/manuals.mjs';
import { createGitHubAccess, isLocalAccessRequest } from '../src/github-access.mjs';
import { createGitHubManuals } from '../src/github-manuals.mjs';
import { createGitHubCabinPacks } from '../src/github-cabin-packs.mjs';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import * as http from 'node:http';
import { distanceNm } from '../public/navlog-model.js';
import { airlineLogoPath } from '../public/airline-logos.js';
import { restorePlanUnits } from '../public/plan-units.js';
import { enrichNavlog } from '../src/navlog-metadata.mjs';
import { buildSessionSnapshot, createFlightSessionStore, recoverySummary } from '../src/flight-session.mjs';
import { createAppDataStore, downsampleTrackSegments, compactPlannedRoute } from '../src/appdata-store.mjs';
import { bodyBytes, createLocalBackup } from '../src/local-backup.mjs';
import { createCloudBackup } from '../src/cloud-backup.mjs';
import { CloudError } from '../src/cloud-transport.mjs';

// Use configured proxy variables when available; preserve certificate validation.
http.setGlobalProxyFromEnv?.();

const root = new URL('../public/', import.meta.url);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml', '.json': 'application/json', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const localManuals = new URL('../.local/manuals/', import.meta.url);
const manualsPath = await readFile(new URL('../.local/manuals-path.txt', import.meta.url), 'utf8').catch(error => {
  if (error.code !== 'ENOENT') console.warn('Manual folder configuration could not be read:', error.code);
  return '';
});
const manualsDirectory = process.env.AKIEFB_MANUALS_PATH || manualsPath.replace(/^\uFEFF/u, '').trim() || fileURLToPath(localManuals);
// The launcher supplies a per-process key (and optional native audio endpoint) over its private stdin pipe.
let launcherKey;
let launcherSession;
let launcherAudio;
function validResourceSession(session) {
  return typeof session?.login === 'string' && session.login
    && typeof session.token === 'string' && /^ghu_[A-Za-z0-9]+$/u.test(session.token)
    && Number.isFinite(session.expiresAt) && session.expiresAt > Date.now();
}
try {
  if (!process.stdin.isTTY && process.argv.includes('--launcher-auth')) {
    const { key, session, audio } = JSON.parse(readFileSync(0, 'utf8'));
    if (typeof key === 'string' && /^[a-f0-9]{64}$/u.test(key)) {
      launcherKey = key;
      if (validResourceSession(session)) launcherSession = session;
      if (validBridgeAudioConfig(audio)) launcherAudio = audio;
    }
  }
} catch { /* Standalone mode can still serve local features. */ }
if (!launcherAudio) {
  const envAudio = { url: process.env.AKIEFB_BRIDGE_AUDIO_URL, token: process.env.AKIEFB_BRIDGE_AUDIO_TOKEN };
  if (validBridgeAudioConfig(envAudio)) launcherAudio = envAudio;
}
let githubAccess = createGitHubAccess({ initialSession: launcherSession });
launcherSession = undefined;
let loginRequestUntil = 0;
const loginRequested = () => Date.now() < loginRequestUntil;
const githubManuals = createGitHubManuals({
  token: () => githubAccess.launcherSession()?.token,
  tag: process.env.AKIEFB_MANUALS_RELEASE_TAG || undefined,
  cacheDirectory: fileURLToPath(new URL('../.local/manuals-cache/', import.meta.url)),
});
const accessHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
function flightReply(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { ...accessHeaders, 'Content-Length': Buffer.byteLength(body) }).end(body);
}
const port = Number(process.env.PORT || 4173);
const navlogFile=new URL('../.local/navlog-records.json',import.meta.url);
let navlogRecords={};
try {
  const saved=JSON.parse(await readFile(navlogFile,'utf8'));
  if(saved && typeof saved==='object' && !Array.isArray(saved))navlogRecords=saved;
} catch(e) {if(e.code!=='ENOENT')console.warn('Navlog records could not be loaded:',e.message);}
const simulators = {xplane:new XPlaneService({navlogRecords}),msfs2024:new MsfsService({navlogRecords})};
let simulator = simulators.xplane;
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const appVersion = String(process.env.AKIEFB_APP_VERSION || pkg.version || '0.0.0').trim();
const bootId = String(process.env.AKIEFB_BOOT_ID || randomUUID()).trim();
const bridgeId = randomUUID(), flightPreviews = new Map();
let activeFlight = null;
const sessionFile = process.env.AKIEFB_SESSION_FILE
  ? pathToFileURL(process.env.AKIEFB_SESSION_FILE)
  : new URL('../.local/flight-session.json', import.meta.url);
const conclusionFile = new URL('./flight-conclusion.json', sessionFile);
const appData = createAppDataStore();
const originals = createOfpOriginals({ dir: appData.dir });
const getPlan = createPlanStore({
  directory: new URL('../.local/', import.meta.url),
  loader: options => fetchSimBrief({ ...options, preserveOriginal: originals.capture }),
  metadataLoader: fetchSimBrief, // Metadata repair must not cache a different release's document.
});
function saveOfp(flight) {
  void appData.saveOfp(flight).then(({ ofps }) => {
    const keep = new Set(ofps.map(entry => entry.key));
    for (const item of [activeFlight, pendingRecovery?.activeFlight, ...flightPreviews.values()]) {
      keep.add(item?.plan.originalOfp?.key);
    }
    return originals.prune(keep);
  }).catch(err => console.warn('OFP cache update failed:', err.message));
}
let lastConclusion = null, ops = null, conclusionSave = Promise.resolve();
let retryConclusionAt = 0;
try {
  const report = JSON.parse(await readFile(conclusionFile, 'utf8'));
  if (report?.version === 1 && typeof report.id === 'string') lastConclusion = report;
} catch (error) { if (error.code !== 'ENOENT') console.warn('Flight conclusion could not be loaded:', error.message); }
const visibleConclusion = () => activeFlight ? (ops?.id === activeFlight.id ? ops.report : null) : lastConclusion;
const opsState = () => {
  const report = visibleConclusion();
  return { phase: report ? 'complete' : activeFlight ? ops?.phase ?? 'recording' : 'idle', reportId: report?.id ?? null };
};
const sessionStore = createFlightSessionStore({ file: sessionFile });
let pendingRecovery = await sessionStore.loadRecoverable();
// A restart may have interrupted cleanup immediately after a successful archive.
if (pendingRecovery) {
  const id = pendingRecovery.activeFlight.id;
  if ((await appData.listOpsReports()).some(item => item.id === id) && await appData.getOpsReport(id)) {
    pendingRecovery = null;
    await sessionStore.clear().catch(error => console.warn('Flight session clear failed:', error.message));
  }
}
let lastSessionSaveAt = 0;
let lastSavedOooi = '';
function currentRecoverySummary() {
  if (!pendingRecovery) return null;
  const summary = recoverySummary(pendingRecovery);
  if (!summary) {
    pendingRecovery = null;
    void sessionStore.clear().catch(() => {});
    return null;
  }
  return summary;
}
function oooiSignature(live) {
  const e = live?.events;
  if (!e) return '';
  return [
    `${e.out?.unix ?? ''}:${e.out?.source ?? ''}`,
    `${e.off?.unix ?? ''}:${e.off?.source ?? ''}`,
    `${e.on?.unix ?? ''}:${e.on?.source ?? ''}`,
    `${e.in?.unix ?? ''}:${e.in?.source ?? ''}`,
    live.onCandidate ? 'contact' : '',
  ].join('|');
}
function scheduleSessionSave(immediate = false) {
  if (pendingRecovery) return;
  // setPlan/restoreSession publish before the new recorder has been installed.
  if (!activeFlight || ops?.id !== activeFlight.id) return;
  if (ops?.deleted || ops?.report) {
    if (ops.report && retryConclusionAt && Date.now() >= retryConclusionAt) saveConclusion(ops.report);
    return;
  }
  const now = Date.now();
  const sig = oooiSignature(simulator.live);
  if (!immediate && sig === lastSavedOooi && now - lastSessionSaveAt < 5000) return;
  lastSessionSaveAt = now;
  lastSavedOooi = sig;
  const snapshot = buildSessionSnapshot({ activeFlight, simulator, ops, cabin, now });
  void sessionStore.save(snapshot).catch(error => console.warn('Flight session save failed:', error.message));
}
const flightSession = (seenEvents = simulator.live?.events) => ({ bridgeId, appVersion, bootId, flight: activeFlight, seenEvents, recovery: currentRecoverySummary() });
const telemetryState = (state = simulator.state()) => ({ ...state, bridgeId, appVersion, bootId, flightId: activeFlight?.id ?? null, ops: opsState(), recovery: currentRecoverySummary() });
let xplaneTarget = [process.env.XPLANE_HOST || '127.0.0.1',Number(process.env.XPLANE_PORT || 8086)];
const cabin = new Cabin({ play: launcherAudio ? createBridgeAudioPlayer(launcherAudio) : playOnPc });
let efbClients = 0;
const cabinPacks = createGitHubCabinPacks({ cabin, token: () => githubAccess.launcherSession()?.token });
const events = new EventEmitter();
events.on('state', state => {
  cabin.update(state);
  scheduleSessionSave(false);
});
let navlogSave=Promise.resolve();
function saveNavlog(records) {
  const json=JSON.stringify(records);
  navlogSave=navlogSave.catch(()=>{}).then(async()=>{
    await mkdir(new URL('../.local/',import.meta.url),{recursive:true});
    const temp=new URL('../.local/navlog-records.tmp',import.meta.url);
    await writeFile(temp,json);await rename(temp,navlogFile);
  });
  navlogSave.catch(error=>console.warn('Navlog save failed:',error.message));
}
function touchdownLocation(contact, plan) {
  if (!contact || ![contact.latitude, contact.longitude].every(Number.isFinite)) return null;
  const { flight } = plan;
  const airports = new Map([
    [flight.destination, { latitude: flight.destinationLatitude, longitude: flight.destinationLongitude }],
    [flight.alternate, {}],
    ...(plan.alternates ?? []).map(item => [item.icao, item]),
    [flight.origin, { latitude: flight.originLatitude, longitude: flight.originLongitude }],
  ]);
  let nearest = null, nearestDistance = 8;
  for (const [icao, fallback] of airports) {
    if (!/^[A-Z0-9]{4}$/u.test(icao ?? '')) continue;
    let airport;
    try {
      const data = readGroundNavdata(icao);
      const runway = matchTouchdownRunway(contact, data);
      if (runway) return runway;
      airport = data.airport;
    } catch (error) { console.warn('Touchdown runway could not be read:', error.message); }
    const candidate = airport ? { latitude: airport.lat, longitude: airport.lon } : fallback;
    if (![candidate.latitude, candidate.longitude].every(Number.isFinite)) continue;
    const distance = distanceNm(contact, candidate);
    if (distance < nearestDistance) { nearest = { icao }; nearestDistance = distance; }
  }
  return nearest;
}

function recordConclusion(report) {
  hoppie.reset();
  const plan = activeFlight?.plan ?? null;
  if (report.landing && plan) report.landing.location = touchdownLocation(report.landing.contacts[0], plan);
  if (plan?.flight) {
    if (Number.isFinite(plan.flight.originLatitude) && Number.isFinite(plan.flight.originLongitude)) {
      report.flight.originLatitude = plan.flight.originLatitude;
      report.flight.originLongitude = plan.flight.originLongitude;
    }
    if (Number.isFinite(plan.flight.destinationLatitude) && Number.isFinite(plan.flight.destinationLongitude)) {
      report.flight.destinationLatitude = plan.flight.destinationLatitude;
      report.flight.destinationLongitude = plan.flight.destinationLongitude;
    }
  }
  const eff = simulator.tracker?.result?.() ?? null;
  if (eff) {
    report.efficiency = {
      taxiMinutes: eff.taxiMinutes ?? null,
      taxiExtraMinutes: eff.taxiExtraMinutes ?? null,
      asmaMinutes: eff.asmaMinutes ?? null,
      asmaExtraMinutes: eff.asmaExtraMinutes ?? null,
      actualTripKg: eff.actualTripKg ?? null,
      plannedTripKg: eff.plannedTripKg ?? null,
      fuelDeltaKg: eff.fuelDeltaKg ?? null,
    };
  }
  report.track = {
    segments: downsampleTrackSegments(simulator.track?.segments ?? []),
    plannedRoute: plan ? compactPlannedRoute(plan) : [],
  };
  saveConclusion(report);
}

// Serialize the history and last-report copies with deletion, including OOOI edits.
function saveConclusion(report) {
  retryConclusionAt = 0;
  const recorder = ops;
  const saved = structuredClone(report);
  conclusionSave = conclusionSave.catch(() => {}).then(async () => {
    if (recorder.deleted) return;
    await appData.saveOpsReport(saved);
    lastConclusion = saved;
    const temp = new URL('./flight-conclusion.tmp', conclusionFile);
    await mkdir(new URL('.', conclusionFile), { recursive: true });
    await writeFile(temp, JSON.stringify(saved));
    await rename(temp, conclusionFile);
    if (activeFlight?.id === saved.id) await sessionStore.clear();
    cloud.changed('ops');
  }).catch(error => {
    if (ops?.report === report) retryConclusionAt = Date.now() + 5000;
    console.warn('Flight conclusion could not be saved:', error.message);
  });
}

function deleteConclusion(id) {
  conclusionSave = conclusionSave.catch(() => {}).then(async () => {
    if (lastConclusion?.id === id) {
      await rm(conclusionFile, { force: true });
      lastConclusion = null;
    }
    const recorder = ops?.report?.id === id ? ops : null;
    if (recorder && activeFlight?.id === id) await sessionStore.clear();
    const result = await appData.deleteOpsReport(id);
    if (result.deleted) cloud.changed('ops');
    recorder?.deleteReport();
    if (recorder === ops) retryConclusionAt = 0;
    return result;
  });
  return conclusionSave;
}

for(const service of Object.values(simulators)) {
  service.on('state',state=>{if(service===simulator)events.emit('state',telemetryState(state));});
  service.on('navlog',saveNavlog);
  service.on('sample', (sample, live) => {
    if (service !== simulator || !ops || ops.id !== activeFlight?.id) return;
    const report = ops.update(sample, live);
    if (report) recordConclusion(report);
  });
  service.on('gap', () => { if (service === simulator && !ops?.report) ops?.gap(); });
}
const settingsFile = process.env.AKIEFB_SETTINGS_FILE
  ? pathToFileURL(process.env.AKIEFB_SETTINGS_FILE)
  : new URL('../.local/settings.json', import.meta.url);
let settings = {};
let settingsLoadFailed = false;
async function readSettingsDisk() {
  const saved = JSON.parse(await readFile(settingsFile, 'utf8'));
  return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
}
try {
  settings = await readSettingsDisk();
} catch (e) {
  if (e.code !== 'ENOENT') {
    settingsLoadFailed = true;
    console.warn('Settings could not be loaded:', e.message);
  }
}
const defaultSimulator = process.env.AKIEFB_DEFAULT_SIMULATOR;
if(Object.hasOwn(simulators,settings.simulator))simulator=simulators[settings.simulator];
else if(Object.hasOwn(simulators,defaultSimulator))simulator=simulators[defaultSimulator];
if(['simulator','real'].includes(settings.timeSource))simulator.setTimeSource(settings.timeSource);
if(validCabinVolume(settings.cabinVolume))cabin.setVolume(settings.cabinVolume);
if(validCabinVolume(settings.cabinMusicVolume))cabin.setMusicVolume(settings.cabinMusicVolume);
if (typeof settings.cabinAuto === 'boolean') cabin.auto = settings.cabinAuto;
if (typeof settings.cabinPack === 'string' && Object.hasOwn(cabinPackNames, settings.cabinPack)) {
  cabin.command({ action: 'pack', pack: settings.cabinPack });
}
// The launcher manages the logon code. Tablets only need its setup status.
const pilotIdPattern = /^\d{1,12}$/u;
const acarsIdPattern = /^[A-Za-z0-9_-]{1,64}$/u;
const vatsimCidPattern = /^\d{1,10}$/u;
const storedPilotId = () => (typeof settings.simbriefPilotId === 'string' && pilotIdPattern.test(settings.simbriefPilotId)
  ? settings.simbriefPilotId : '');
const storedAcarsId = () => (typeof settings.hoppieAcarsId === 'string' && acarsIdPattern.test(settings.hoppieAcarsId)
  ? settings.hoppieAcarsId : '');
const storedVatsimCid = () => (typeof settings.vatsimCid === 'string' && vatsimCidPattern.test(settings.vatsimCid)
  ? settings.vatsimCid : '');
const hoppie = createHoppie({ flight: () => activeFlight, logon: storedAcarsId });
function accountEditor(req) {
  return isLocalAccessRequest(req) && !req.headers.origin && !req.headers['sec-fetch-site'] &&
    req.headers['x-akiefb-accounts'] === '1' &&
    (!launcherKey || req.headers['x-akiefb-launcher'] === launcherKey);
}
const bridgeSettings = req => ({
  simbriefPilotId: storedPilotId(),
  ...(accountEditor(req) ? { hoppieAcarsId: storedAcarsId() } : { hoppieConfigured: Boolean(storedAcarsId()) }),
  vatsimCid: storedVatsimCid(),
});
let settingsSave=Promise.resolve();
function withSettingsLock(operation) {
  const task = settingsSave.then(async()=>{
    if (settingsLoadFailed) {
      try {
        settings = { ...(await readSettingsDisk()), ...settings };
        settingsLoadFailed = false;
      } catch (e) {
        if (e.code === 'ENOENT') settingsLoadFailed = false;
      }
    }
    return operation();
  });
  settingsSave = task.then(() => {}, () => {});
  return task;
}
function saveSettings(change, apply) {
  return withSettingsLock(async () => {
    const next={...settings,...change};
    // The temp file has to sit next to the target: a rename across devices fails with EXDEV.
    await mkdir(new URL('.',settingsFile),{recursive:true});
    const temp=new URL(`settings.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2,6)}.tmp`,settingsFile);
    await writeFile(temp,JSON.stringify(next));await rename(temp,settingsFile);
    settings=next;apply();
    if ('timeSource' in change) cloud.changed('clock');
    if ('cabinVolume' in change || 'cabinMusicVolume' in change) cloud.changed('audio');
    if ('simbriefPilotId' in change || 'vatsimCid' in change || 'crew' in change) cloud.changed('pilot');
  });
}
const localBackup = createLocalBackup({
  store: appData, settingsFile, reply: flightReply,
  changed: (...groups) => cloud.changed(...groups),
  runExclusive(operation) {
    // Queue a single transaction behind any in-flight save, edit or removal.
    const result = conclusionSave.catch(() => {}).then(() => withSettingsLock(() => {
      if (settingsLoadFailed) throw new Error('Repair the local settings file before using backup.');
      return operation();
    }));
    conclusionSave = result.then(() => {}, () => {});
    return result;
  },
  readState: () => ({
    settings, clock: { timeSource: simulator.timeSource },
    audio: { cabinVolume: cabin.volume, cabinMusicVolume: cabin.musicVolume },
    clockLocked: Boolean(pendingRecovery || (activeFlight && !ops?.report && !ops?.deleted)),
    excludeIds: [activeFlight?.id, pendingRecovery?.activeFlight?.id, lastConclusion?.id].filter(Boolean),
  }),
  applySettings(next, { clock, audio }) {
    settings = next;
    if (audio) {
      cabin.setVolume(audio.cabinVolume);
      cabin.setMusicVolume(audio.cabinMusicVolume);
    }
    if (clock && simulator.timeSource !== clock.timeSource) simulator.setTimeSource(clock.timeSource);
  },
});
const cloudAddressFile = new URL('./cloud-url.txt', settingsFile);
const configuredCloud = process.env.AKIEFB_CLOUD_URL ?? await readFile(cloudAddressFile, 'utf8')
  .then(value => value.trim()).catch(error => error.code === 'ENOENT' ? pkg.akiEfbCloudUrl : 'invalid');
const launcherPrefs = new URL('./bridge-prefs.txt', settingsFile);
const launcherChanged = () => cloud.changed('bridge');
const cloud = createCloudBackup({
  dir: appData.dir, endpoint: configuredCloud, snapshot: localBackup.snapshot,
  onScheduleChange(watchLauncher) {
    unwatchFile(launcherPrefs, launcherChanged);
    if (watchLauncher) watchFile(launcherPrefs, { interval: 10_000, persistent: false }, launcherChanged);
  },
});

async function handleCloud(req, res, action) {
  if (req.method !== 'POST' || !isLocalAccessRequest(req) || req.headers.origin !== 'http://' + req.headers.host
      || req.headers['x-akiefb-backup'] !== '1' || req.headers['content-type']?.split(';')[0] !== 'application/json') {
    return flightReply(res, 403, { error: 'Use the local EFB on the Bridge PC.' });
  }
  try {
    const limit = ['upload', 'configure', 'preferences'].includes(action) ? 1024 * 1024 : 2048;
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await bodyBytes(req, limit)));
    const result = await cloud.dispatch(action, input);
    if (Buffer.isBuffer(result)) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' }).end(result);
    } else flightReply(res, 200, result);
  } catch (error) {
    req.resume();
    // JSON parsing errors can quote part of a recovery key.
    if (error instanceof CloudError) flightReply(res, error.status, { error: error.message });
    else flightReply(res, 400, { error: 'Invalid cloud request. Check the selected settings.' });
  }
}
function selectSimulator(name) {
  const next=simulators[name];
  if(next===simulator)return;
  const {plan,timeSource}=simulator;
  simulator.disconnect();
  simulator.interrupt('The simulator changed. Start a new record.');
  simulator=next;
  if (activeFlight && !ops?.report && !ops?.deleted) ops = new OpsRecorder({ ...activeFlight, simulator: simulator.simulator });
  simulator.setTimeSource(timeSource);
  if(plan)simulator.setPlan(plan);
  simulator.connect(...xplaneTarget);
}
const departureData = createDepartureData({ weatherFetcher: weatherFetch, weatherDirectory: new URL('../.local/wx/', import.meta.url) });
const wxData = createWxData();
const radarData = createRadarData();
const navigraph = createNavigraph({
  directory: new URL('../.local/', import.meta.url),
  credentials: navigraphCredentials({ file: new URL('../.local/navigraph-client.json', import.meta.url) }),
});
const groundMap = createGroundMap({
  readLayout: readProjectLayout,
  readDetail: process.env.AKIEFB_AIRPORT_DETAIL === '0' ? null : createAirportDetail({
    appVersion,
    directory: fileURLToPath(new URL('../.local/airport-layouts/', import.meta.url)),
  }),
});
const vatsimTraffic = createVatsimTraffic();
const vatsimCtr = createVatsimCtr({
  getSnapshot: () => vatsimTraffic.getSnapshot(),
  cacheDirectory: new URL('../.local/wx/', import.meta.url),
});
const gzipAsync = promisify(gzip);

async function mapReply(req, res, value) {
  const body = Buffer.from(JSON.stringify(value));
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
  const gzipAccepted = req.headers['accept-encoding']?.split(',').some(item => {
    const [name, quality] = item.trim().toLowerCase().split(/\s*;\s*q\s*=\s*/u);
    return name === 'gzip' && (quality === undefined || Number(quality) > 0);
  });
  if (body.length > 1024 && gzipAccepted) {
    const compressed = await gzipAsync(body);
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' }).end(compressed);
  } else res.writeHead(200, headers).end(body);
}
simulator.connect(...xplaneTarget);
async function jsonBody(req, limit = 8192) {
  let body='';
  for await (const chunk of req) { body+=chunk; if(Buffer.byteLength(body)>limit) throw new Error('Request is too large'); }
  return JSON.parse(body || '{}');
}
const server = createServer(async (req, res) => {
  res.setHeader('X-AkiEFB-Version', appVersion);
  res.setHeader('X-AkiEFB-Boot-Id', bootId);
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/backup/')) {
      await localBackup.handle(req, res, url.pathname.slice('/api/backup/'.length));
      return;
    }
    if (url.pathname.startsWith('/api/cloud/')) {
      await handleCloud(req, res, url.pathname.slice('/api/cloud/'.length));
      return;
    }
    if (url.pathname === '/api/status' && req.method === 'GET') {
      flightReply(res, 200, { ok: true, version: appVersion, bootId, bridgeId });
      return;
    }
    if (url.pathname === '/api/github/login' && ['GET', 'POST'].includes(req.method)) {
      if (!isLocalAccessRequest(req) || (req.method === 'POST' && req.headers.origin !== `http://${req.headers.host}`)) {
        res.writeHead(403, accessHeaders).end();
        return;
      }
      if (!launcherKey) { res.writeHead(409, accessHeaders).end(); return; }
      if (req.method === 'POST') loginRequestUntil = Date.now() + 20 * 60_000;
      res.writeHead(200, accessHeaders).end(JSON.stringify({ requested: loginRequested() }));
      return;
    }
    if (url.pathname === '/api/github/launcher' && ['GET', 'POST'].includes(req.method)) {
      if (!isLocalAccessRequest(req) || req.headers.origin || !launcherKey || req.headers['x-akiefb-launcher'] !== launcherKey) {
        res.writeHead(403, accessHeaders).end();
        return;
      }
      if (req.method === 'POST') {
        const { action, session } = await jsonBody(req);
        if ((action === 'session' && !validResourceSession(session))
            || !['session', 'cancel', 'logout'].includes(action)) {
          res.writeHead(400, accessHeaders).end();
          return;
        }
        if (action !== 'cancel') {
          githubAccess.logout();
          githubAccess = createGitHubAccess({ initialSession: action === 'session' ? session : undefined });
          githubManuals.clearCatalog();
          cabinPacks.clearCatalog();
        }
        loginRequestUntil = 0;
      }
      res.writeHead(200, accessHeaders).end(JSON.stringify({ requested: loginRequested() }));
      return;
    }
    if (url.pathname === '/api/manuals' || url.pathname.startsWith('/api/manuals/')) {
      if (!isLocalAccessRequest(req)) {
        res.writeHead(403, accessHeaders).end(JSON.stringify({ code: 'windows-only' }));
        return;
      }
      const access = await githubAccess.checkAccess();
      if (access.status !== 200) {
        res.writeHead(access.status, accessHeaders).end(JSON.stringify({
          code: access.code,
          launcher: Boolean(launcherKey),
          ...(access.reason ? { reason: access.reason } : {}),
        }));
        return;
      }
      const includeCloud = !(url.pathname === '/api/manuals' && url.searchParams.get('local') === '1');
      await serveManuals(req, res, url.pathname, manualsDirectory, includeCloud ? githubManuals : undefined);
      return;
    }
    if (url.pathname === '/api/manuals-catalog' && ['GET', 'POST'].includes(req.method)) {
      if (!isLocalAccessRequest(req) || req.headers['x-akiefb-manuals'] !== '1' || req.headers.origin) {
        res.writeHead(403, accessHeaders).end(JSON.stringify({ error: 'Use Manuals in the Windows launcher.' }));
        return;
      }
      const access = await githubAccess.checkAccess();
      if (access.status !== 200) {
        const error = access.status === 503 ? 'GitHub is temporarily unavailable.'
          : access.status === 403 ? 'Your GitHub account does not have access to flight manuals.'
          : 'Sign in with GitHub to view and download flight manuals.';
        res.writeHead(access.status, accessHeaders).end(JSON.stringify({
          code: access.code,
          needsSignIn: Boolean(launcherKey && access.status === 401),
          error,
        }));
        return;
      }
      if (req.method === 'GET') {
        const result = await githubManuals.listDetailed(manualsDirectory);
        res.writeHead(200, accessHeaders).end(JSON.stringify({ ...result, needsSignIn: false }));
      } else {
        try {
          await githubManuals.startDownload((await jsonBody(req)).id);
          res.writeHead(202, accessHeaders).end('{}');
        } catch (error) {
          res.writeHead(400, accessHeaders).end(JSON.stringify({ error: error.message }));
        }
      }
      return;
    }
    if (url.pathname === '/api/cabin-packs' && ['GET', 'POST'].includes(req.method)) {
      if (!isLocalAccessRequest(req) || req.headers['x-akiefb-voice-packs'] !== '1' || req.headers.origin) {
        res.writeHead(403, accessHeaders).end(JSON.stringify({ error: 'Use Voice packs in the Windows launcher.' }));
        return;
      }
      const access = await githubAccess.checkAccess();
      if (access.status !== 200) {
        const error = access.status === 503 ? 'GitHub is temporarily unavailable.'
          : access.status === 403 ? 'Your GitHub account does not have access to voice packs.'
          : 'Sign in with GitHub to view and download voice packs.';
        res.writeHead(access.status, accessHeaders).end(JSON.stringify({
          code: access.code,
          needsSignIn: Boolean(launcherKey && access.status === 401),
          error,
        }));
        return;
      }
      if (req.method === 'GET') {
        const result = await cabinPacks.list({ includeCloud: true });
        res.writeHead(200, accessHeaders).end(JSON.stringify({ ...result, needsSignIn: false }));
      } else {
        try {
          await cabinPacks.start((await jsonBody(req)).id);
          res.writeHead(202, accessHeaders).end('{}');
        } catch (error) {
          res.writeHead(400, accessHeaders).end(JSON.stringify({ error: error.message }));
        }
      }
      return;
    }
    if (url.pathname === '/api/cabin' && ['GET', 'POST'].includes(req.method)) {
      let status = 200, result;
      try {
        if (req.method === 'POST' && req.headers.origin !== `http://${req.headers.host}`) throw new Error('Use the EFB to control cabin audio');
        if (req.method === 'GET') result = cabin.state();
        else {
          const body = await jsonBody(req);
          if (body.action === 'volume' && validCabinVolume(body.volume)) {
            await saveSettings({ cabinVolume: body.volume }, () => cabin.setVolume(body.volume));
            result = cabin.state();
          } else if (body.action === 'musicVolume' && validCabinVolume(body.volume)) {
            await saveSettings({ cabinMusicVolume: body.volume }, () => cabin.setMusicVolume(body.volume));
            result = cabin.state();
          } else if ((body.action === 'auto' && typeof body.enabled === 'boolean')
            || (body.action === 'pack' && typeof body.pack === 'string' && Object.hasOwn(cabinPackNames, body.pack))) {
            const change = body.action === 'auto' ? { cabinAuto: body.enabled } : { cabinPack: body.pack };
            await saveSettings(change, () => { result = cabin.command(body); });
            scheduleSessionSave(true);
          } else {
            result = cabin.command(body);
            scheduleSessionSave(true);
          }
        }
      } catch (error) { status = 400; result = { error: error.message }; }
      res.writeHead(status, {'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(result)); return;
    }
    if (url.pathname === '/api/xplane/events' && req.method === 'GET') {
      // The desktop Bridge monitors this same stream without opening a tablet.
      if (url.searchParams.get('client') === 'efb') {
        if (++efbClients === 1) cabin.setEfbConnected(true);
        res.once('close', () => {
          if (--efbClients === 0) cabin.setEfbConnected(false);
        });
      }
      subscribe({ req, res, events, telemetryState });
      return;
    }
    if (url.pathname.startsWith('/api/xplane/') && req.method === 'POST') {
      try {
        if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new Error('Use the EFB page for this action');
        // A long-haul LOG edit carries the coordinates of every fix in its route signature.
        const b=await jsonBody(req, url.pathname==='/api/xplane/navlog' ? 65536 : undefined);
        if(url.pathname!=='/api/xplane/source' && b.simulator && b.simulator!==simulator.simulator)throw new Error('The simulator changed. Try again.');
        switch(url.pathname) {
          case '/api/xplane/navlog':
            if (['departure', 'arrival', 'direct', 'resume', 'modify', 'revert'].includes(b.action) && (!activeFlight || b.flightId !== activeFlight.id)) {
              throw new Error('The active flight changed. Refresh LOG.');
            }
            simulator.editNavlog(b);await navlogSave;break;
          case '/api/xplane/settings':
            if(!['simulator','real'].includes(b.timeSource))throw new Error('Invalid time source');
            await saveSettings({timeSource:b.timeSource},()=>simulator.setTimeSource(b.timeSource));
            scheduleSessionSave(true);break;
          case '/api/xplane/source':
            if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress))throw new Error('Select the simulator in the desktop launcher');
            if(typeof b.simulator!=='string' || !Object.hasOwn(simulators,b.simulator))throw new Error('Unknown simulator');
            await saveSettings({simulator:b.simulator},()=>selectSimulator(b.simulator));
            scheduleSessionSave(true);break;
          case '/api/xplane/connect':
            if(simulator===simulators.xplane){
              const target=[b.host ?? xplaneTarget[0],b.port ?? xplaneTarget[1]];
              simulator.connect(...target);xplaneTarget=target;
            }else simulator.connect();
            break;
          case '/api/xplane/disconnect': simulator.disconnect(); break;
          case '/api/xplane/start': {
            if(!activeFlight) throw new Error('Confirm a flight plan first.');
            if(String(b.pilotId)!==activeFlight.pilotId || b.flightKey!==simulator.live?.key) {
              throw new Error('The plan changed. Refresh and start a new record.');
            }
            simulator.start(activeFlight.plan,b.references);
            scheduleSessionSave(true); break;
          }
          case '/api/xplane/out': simulator.markOut(); scheduleSessionSave(true); break;
          case '/api/xplane/oooi': {
            simulator.editOooi(b);
            if (ops?.report && ops.id === activeFlight?.id) {
              syncReportOooi(ops.report, simulator.live);
              saveConclusion(ops.report);
            }
            scheduleSessionSave(true);
            break;
          }
          default: throw new Error('Unknown action');
        }
        res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(telemetryState()));
      } catch(e) {res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e.message}));} return;
    }
    if (url.pathname === '/api/crew' && ['GET', 'POST'].includes(req.method)) {
      let status = 200, result;
      try {
        if (req.method === 'POST') {
          if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new Error('Use the EFB page to edit the crew');
          const body = await jsonBody(req);
          await saveSettings({ crew: body.reset === true ? undefined : normalizeCrew(body.crew) }, () => {});
        }
        result = savedCrew(settings);
      } catch (error) { status = 400; result = { error: error.message }; }
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result)); return;
    }
    if (url.pathname.startsWith('/api/navigraph/') && req.method === 'POST') {
      let status = 200, result;
      try {
        if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new Error('Use the EFB page to sign in');
        if (url.pathname === '/api/navigraph/login') result = await navigraph.login();
        else if (url.pathname === '/api/navigraph/cancel') { navigraph.cancel(); result = await navigraph.status(); }
        else if (url.pathname === '/api/navigraph/logout') { await navigraph.logout(); result = await navigraph.status(); }
        else { status = 404; result = { error: 'Unknown action' }; }
      } catch (error) { status = 400; result = { error: error.message, code: error.code ?? null }; }
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result)); return;
    }
    if (url.pathname === '/api/dcl') {
      if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host ||
          req.headers['x-akiefb-dcl'] !== '1' || req.headers['content-type']?.split(';')[0] !== 'application/json') {
        flightReply(res, 403, { error: 'Use DEP on the EFB to manage DCL.' });
        return;
      }
      const body = await jsonBody(req, 2048).catch(() => null);
      if (!body) { flightReply(res, 400, { error: 'Invalid DCL request.' }); return; }
      try {
        flightReply(res, 200, await hoppie.command(body));
      } catch (error) {
        flightReply(res, 400, { error: error.message });
      }
      return;
    }
    if (url.pathname === '/api/bridge-settings' && ['GET', 'POST'].includes(req.method)) {
      try {
        if (req.method === 'GET') { flightReply(res, 200, bridgeSettings(req)); return; }
        if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) {
          throw new Error('Set the account details in the desktop launcher');
        }
        const body = await jsonBody(req);
        const change = {};
        if (Object.hasOwn(body, 'simbriefPilotId')) {
          const value = String(body.simbriefPilotId ?? '').trim();
          if (value && !pilotIdPattern.test(value)) throw new Error('The SimBrief Pilot ID is the number in your SimBrief account settings');
          change.simbriefPilotId = value;
        }
        if (Object.hasOwn(body, 'hoppieAcarsId')) {
          if (!accountEditor(req)) throw new Error('Set the Hoppie logon code in Bridge Settings');
          const value = String(body.hoppieAcarsId ?? '').trim();
          if (value && !acarsIdPattern.test(value)) throw new Error('The Hoppie logon code is letters and digits');
          change.hoppieAcarsId = value;
        }
        if (Object.hasOwn(body, 'vatsimCid')) {
          const value = String(body.vatsimCid ?? '').trim();
          if (value && !vatsimCidPattern.test(value)) throw new Error('The VATSIM CID is the numeric ID on your VATSIM account');
          change.vatsimCid = value;
        }
        const previousLogon = storedAcarsId();
        await saveSettings(change, () => {
          if (storedAcarsId() !== previousLogon) hoppie.reset();
        });
        flightReply(res, 200, bridgeSettings(req));
      } catch (error) {
        flightReply(res, 400, { error: error.message });
      }
      return;
    }
    if (url.pathname === '/api/vatsim/traffic' && req.method === 'GET') {
      try {
        const parseCoord = (name, max) => {
          const raw = url.searchParams.get(name);
          if (raw === null || raw === '') return undefined;
          const n = Number(raw);
          return Number.isFinite(n) && Math.abs(n) <= max ? n : NaN;
        };
        const west = parseCoord('west', 180);
        const east = parseCoord('east', 180);
        const south = parseCoord('south', 90);
        const north = parseCoord('north', 90);
        if ([west, south, east, north].some(v => Number.isNaN(v))) {
          flightReply(res, 400, { error: 'Invalid traffic viewport bounds.' });
          return;
        }
        const limitRaw = url.searchParams.get('limit');
        const limit = limitRaw ? Number(limitRaw) : 400;
        const excludeCid = storedVatsimCid();
        const activeCallsign = activeFlight?.plan?.flight?.airline?.callsign || activeFlight?.plan?.flight?.number || '';
        const excludeCallsign = url.searchParams.get('callsign') || activeCallsign;
        const result = await vatsimTraffic.query({ west, south, east, north, excludeCid, excludeCallsign, limit });
        flightReply(res, 200, result);
      } catch {
        flightReply(res, 503, { error: 'VATSIM traffic feed is currently unavailable.' });
      }
      return;
    }
    if (url.pathname === '/api/vatsim/ctr' && req.method === 'GET') {
      try {
        const result = await vatsimCtr.query();
        const body = Buffer.from(JSON.stringify(result));
        const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
        if (/\bgzip\b/u.test(req.headers['accept-encoding'] ?? '') && body.length > 1024) {
          res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip' });
          res.end(await gzipAsync(body));
          return;
        }
        res.writeHead(200, headers).end(body);
      } catch {
        flightReply(res, 503, { error: 'VATSIM CTR sector data is currently unavailable.' });
      }
      return;
    }
    if (url.pathname === '/api/radio/com1-standby' && req.method === 'POST') {
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
        flightReply(res, 403, { error: 'Open the EFB from the desktop bridge address to tune COM1.' });
        return;
      }
      try {
        const body = await jsonBody(req);
        const parsed = parseComFrequency(body?.frequency);
        const tuned = await simulator.tuneCom1Standby(parsed.formatted);
        flightReply(res, 200, tuned);
      } catch (error) {
        const msg = error?.message || 'Unable to tune COM1 standby.';
        const status = /connect to/iu.test(msg) ? 503 : 400;
        flightReply(res, status, { error: msg });
      }
      return;
    }
    if (url.pathname === '/api/flight-track' && req.method === 'GET') {
      flightReply(res, 200, {
        ...simulator.track.serialize(),
        version: simulator.track.version,
        seq: simulator.track.seq,
        count: simulator.track.pointCount,
      });
      return;
    }
    if (url.pathname === '/api/flight-track/clear' && req.method === 'POST') {
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
        flightReply(res, 403, { error: 'Open the EFB from the desktop bridge address to clear the track.' });
        return;
      }
      simulator.clearTrack();
      scheduleSessionSave(true);
      flightReply(res, 200, {
        cleared: true,
        ...simulator.track.serialize(),
        version: simulator.track.version,
        seq: simulator.track.seq,
        count: simulator.track.pointCount,
      });
      return;
    }
    if (url.pathname === '/api/flight-recovery' && ['GET', 'POST'].includes(req.method)) {
      try {
        if (req.method === 'GET') {
          const summary = currentRecoverySummary();
          flightReply(res, 200, summary ? { available: true, ...summary } : { available: false });
          return;
        }
        if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
          flightReply(res, 403, { error: 'Open the EFB from the desktop bridge address to manage flight recovery.' });
          return;
        }
        const { action } = await jsonBody(req);
        if (action === 'discard') {
          pendingRecovery = null;
          await sessionStore.clear();
          simulator.publish();
          flightReply(res, 200, { restored: false, available: false });
          return;
        }
        if (action === 'restore') {
          const summary = currentRecoverySummary();
          if (!summary || !pendingRecovery) {
            flightReply(res, 409, { error: 'The saved flight session is no longer available or has expired.', available: false });
            return;
          }
          const saved = pendingRecovery;
          pendingRecovery = null;
          if (typeof saved.simulator === 'string' && Object.hasOwn(simulators, saved.simulator) && simulators[saved.simulator] !== simulator) {
            simulator.disconnect();
            simulator = simulators[saved.simulator];
            simulator.connect(...xplaneTarget);
          }
          const restoredPlan = normalizePlanAirline(enrichNavlog(restorePlanUnits(saved.activeFlight.plan)));
          activeFlight = {
            id: saved.activeFlight.id,
            pilotId: saved.activeFlight.pilotId,
            plan: restoredPlan,
          };
          simulator.restoreSession({
            plan: restoredPlan,
            timeSource: ['simulator', 'real'].includes(settings.timeSource) ? settings.timeSource : saved.timeSource,
            live: saved.live,
            tracker: saved.tracker,
            track: saved.track,
          });
          ops = new OpsRecorder({ ...activeFlight, simulator: simulator.simulator });
          ops.restore(saved.ops);
          cabin.restore(saved.cabin, telemetryState());
          if (!saved.cabin?.pack) cabin.matchFlight(restoredPlan.flight);
          scheduleSessionSave(true);
          await sessionStore.flush();
          simulator.publish();
          flightReply(res, 200, {
            restored: true,
            available: false,
            ...flightSession(simulator.live?.events ?? {}),
          });
          return;
        }
        flightReply(res, 400, { error: 'Unknown recovery action' });
      } catch (error) {
        flightReply(res, 400, { error: error.message });
      }
      return;
    }
    if (url.pathname === '/api/simbrief' && ['GET', 'POST'].includes(req.method)) {
      if (req.method === 'GET') {
        flightReply(res, 200, flightSession()); return;
      }
      const { origin, host } = req.headers;
      const json = /^application\/json(?:\s*;|$)/iu.test(req.headers['content-type'] ?? '');
      if (!json || (origin && origin !== new URL(`http://${host}`).origin)) {
        flightReply(res, 403, { error: 'Open the EFB from the desktop bridge address to import a flight.' }); return;
      }
      try {
        const { action, pilotId: suppliedPilotId, id, key, automatic } = await jsonBody(req);
        let result = null;
        if (action === 'fetch') {
          const pilotId = typeof suppliedPilotId === 'string' ? suppliedPilotId.trim() : storedPilotId();
          if (!pilotIdPattern.test(pilotId)) {
            throw new Error(suppliedPilotId ? 'Enter a valid Pilot ID' : 'Set the SimBrief Pilot ID in the AkiEFB launcher');
          }
          if (automatic === true && activeFlight) {
            flightReply(res, 200, flightSession()); return;
          }
          const { plan, stale, error } = await getPlan(pilotId, true);
          if (stale) throw new Error(error);
          if (res.destroyed) return;
          if (automatic === true && activeFlight) {
            flightReply(res, 200, flightSession()); return;
          }
          const preview = { id: randomUUID(), pilotId, plan };
          flightPreviews.set(preview.id, preview);
          if (flightPreviews.size > 8) flightPreviews.delete(flightPreviews.keys().next().value);
          saveOfp(preview);
          result = { bridgeId, id: preview.id, flight: plan.flight, times: plan.planned.times };
        } else if (action === 'load-saved') {
          if (typeof key !== 'string' || !key.trim()) throw new Error('Select a saved OFP first.');
          const saved = await appData.getSavedOfp(key.trim());
          if (!saved) throw new Error('That saved OFP is no longer available.');
          const restoredPlan = normalizePlanAirline(enrichNavlog(restorePlanUnits(saved.plan)));
          const preview = { id: randomUUID(), pilotId: saved.pilotId || storedPilotId(), plan: restoredPlan };
          flightPreviews.set(preview.id, preview);
          if (flightPreviews.size > 8) flightPreviews.delete(flightPreviews.keys().next().value);
          result = { bridgeId, id: preview.id, flight: restoredPlan.flight, times: restoredPlan.planned.times };
        } else if (action === 'confirm') {
          if (activeFlight && activeFlight.id === id) result = flightSession();
          else {
            const preview = flightPreviews.get(id);
            if (!preview) throw new Error('Fetch the flight plan again before confirming.');
            const previous = activeFlight, record = simulator.live;
            activeFlight = preview;
            try { simulator.setPlan(preview.plan); }
            catch (error) { activeFlight = previous; throw error; }
            hoppie.reset();
            // Reconfirming the same leg may issue a new preview ID. Keep its manual override.
            if (simulator.live?.key !== record?.key) cabin.matchFlight(preview.plan.flight);
            pendingRecovery = null;
            if (ops && simulator.live === record) { ops.id = preview.id; ops.plan = preview.plan; }
            else ops = new OpsRecorder({ ...preview, simulator: simulator.simulator });
            flightPreviews.delete(id);
            saveOfp(preview);
            void originals.read(preview.plan.originalOfp, 'pdf').catch(() => {});
            scheduleSessionSave(true);
            simulator.publish();
            result = flightSession(simulator.live === record ? record.events : {});
          }
        } else if (action === 'discard') {
          flightPreviews.delete(id);
        } else throw new Error('Unknown flight action');
        flightReply(res, 200, result);
      } catch (error) {
        flightReply(res, 400, { error: error.message });
      }
      return;
    }
    if (url.pathname.startsWith('/api/ops/history/') && req.method === 'DELETE') {
      const { origin, host } = req.headers;
      if (origin && origin !== new URL(`http://${host}`).origin) {
        res.writeHead(403, accessHeaders).end(JSON.stringify({ error: 'Forbidden' }));
        return;
      }
      const reportId = decodeURIComponent(url.pathname.slice('/api/ops/history/'.length));
      const outcome = await deleteConclusion(reportId);
      res.writeHead(200, accessHeaders).end(JSON.stringify(outcome));
      return;
    }
    if (url.pathname === '/api/ofp/original' && ['GET', 'HEAD'].includes(req.method)) {
      const id = url.searchParams.get('id');
      const flight = activeFlight?.id === id ? activeFlight : flightPreviews.get(id);
      const original = flight?.plan.originalOfp;
      const document = await originals.read(original, url.searchParams.get('format'));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      if (!document || (flight !== activeFlight && flight !== flightPreviews.get(id))) {
        flightReply(res, 404, { error: 'Original OFP unavailable for this flight.' });
      } else if (url.searchParams.get('info') === '1') {
        flightReply(res, 200, {
          format: document.format, key: original.key, hasHtml: original.hasHtml,
          release: flight.plan.release, generatedUnix: flight.plan.generatedUnix,
        });
      } else if (document.format === 'html') {
        flightReply(res, 200, { html: document.html });
      } else if (!await serveManualFile(req, res, document.path, accessHeaders, document.size)) {
        flightReply(res, 404, { error: 'Original PDF unavailable.' });
      }
      return;
    }
    if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
    if (url.pathname === '/api/ofp/recent') {
      const ofps = await appData.listSavedOfps();
      res.writeHead(200, accessHeaders).end(JSON.stringify({ ofps }));
      return;
    }
    if (url.pathname === '/api/ops/history') {
      const reports = await appData.listOpsReports();
      res.writeHead(200, accessHeaders).end(JSON.stringify({ reports, ...opsState() }));
      return;
    }
    if (url.pathname.startsWith('/api/ops/history/')) {
      const reportId = decodeURIComponent(url.pathname.slice('/api/ops/history/'.length));
      const report = await appData.getOpsReport(reportId);
      if (!report) {
        res.writeHead(404, accessHeaders).end(JSON.stringify({ error: 'Report not found' }));
        return;
      }
      res.writeHead(200, accessHeaders).end(JSON.stringify({ report }));
      return;
    }
    if (url.pathname === '/api/ops') {
      res.writeHead(200, accessHeaders).end(JSON.stringify({ ...opsState(), report: visibleConclusion() }));
      return;
    }
    if (url.pathname === '/api/navigraph/status') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(await navigraph.status())); return;
    }
    if (url.pathname === '/api/chart/route') {
      const query = chartRouteQuery(url.searchParams);
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      if (!query) {
        res.writeHead(400, headers).end(JSON.stringify({ error: 'Enter a route of up to 1,200 characters' })); return;
      }
      await mapReply(req, res, readChartRoute(query)); return;
    }
    if (url.pathname === '/api/chart' || url.pathname === '/api/chart/procedures') {
      const procedures = url.pathname.endsWith('/procedures');
      const query = (procedures ? chartProcedureQuery : chartQuery)(url.searchParams);
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      if (!query) {
        res.writeHead(400, headers).end(JSON.stringify({ error: 'Invalid chart query' })); return;
      }
      const result = (procedures ? readChartProcedures : readChartNavdata)(query);
      await mapReply(req, res, result); return;
    }
    if (url.pathname === '/api/ground-map') {
      const icao = url.searchParams.get('icao')?.trim().toUpperCase();
      if (!/^[A-Z0-9]{4}$/u.test(icao ?? '')) {
        res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'Invalid airport ICAO' })); return;
      }
      await mapReply(req, res, await groundMap.get(icao, {
        runwaysOnly: url.searchParams.get('runways') === '1',
        detail: url.searchParams.get('detail') === '1',
      })); return;
    }
    if (url.pathname === '/api/radar/meta') {
      try {
        const data = await radarData.meta();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(data));
      } catch (error) {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ available: false, provider: 'rainviewer', error: error.message }));
      }
      return;
    }
    const radarTileMatch = url.pathname.match(/^\/api\/radar\/tile\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/u);
    if (radarTileMatch) {
      try {
        const [, ts, z, x, y] = radarTileMatch;
        const result = await radarData.tile({ ts, z, x, y });
        res.writeHead(200, {
          'Content-Type': result.contentType,
          'Content-Length': result.body.length,
          'Cache-Control': 'public, max-age=300',
        });
        res.end(result.body);
      } catch (error) {
        const status = error.status === 400 ? 400 : 503;
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: error.message }));
      }
      return;
    }
    if (url.pathname === '/api/wx-grid' || url.pathname === '/api/wx-sigmets' || url.pathname === '/api/wx-sigwx') {
      let data;
      if (url.pathname === '/api/wx-grid') {
        const bounds = Object.fromEntries(['south', 'north', 'west', 'east'].map(key => {
          const value = url.searchParams.get(key);
          return [key, value?.trim() ? Number(value) : NaN];
        }));
        const { south, north, west, east } = bounds;
        if (!Object.values(bounds).every(Number.isFinite) || south < -85 || north > 85 || north <= south ||
            west < -180 || west >= 180 || east <= west || east - west > 360) {
          res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Invalid weather bounds'})); return;
        }
        data = await wxData.grid(bounds);
      } else if (url.pathname === '/api/wx-sigwx') {
        data = await wxData.sigwx();
      } else data = await wxData.sigmets();
      res.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(data)); return;
    }
    if (url.pathname === '/api/enroute-airports') {
      const lat = url.searchParams.get('lat'), lon = url.searchParams.get('lon');
      const latitude = Number(lat), longitude = Number(lon), aircraft = url.searchParams.get('aircraft')?.toUpperCase();
      if (!lat?.trim() || !lon?.trim() || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
          !Number.isFinite(longitude) || Math.abs(longitude) > 180 || !/^[A-Z0-9]{2,4}$/u.test(aircraft ?? '')) {
        res.writeHead(400, {'Content-Type':'application/json'}); res.end(JSON.stringify({error:'Invalid position or aircraft'})); return;
      }
      const result = enrouteAirports({latitude,longitude,aircraft});
      res.writeHead(200, {'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify(result)); return;
    }
    if (url.pathname === '/api/airport-procedure-preview') {
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      const query = procedurePreviewQuery(url.searchParams);
      if (!query) {
        res.writeHead(400, headers); res.end(JSON.stringify({ error: 'Invalid procedure preview query' })); return;
      }
      res.writeHead(200, headers); res.end(JSON.stringify(readProcedureCatalog(query))); return;
    }
    if (['/api/airport-runways', '/api/airport-arrival', '/api/airport-atis', '/api/airport-weather'].includes(url.pathname)) {
      const icao = url.searchParams.get('icao')?.trim().toUpperCase();
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      if (!/^[A-Z0-9]{4}$/u.test(icao ?? '')) {
        res.writeHead(400, headers); res.end(JSON.stringify({ error: 'Invalid airport ICAO' })); return;
      }
      const source = url.searchParams.get('source') ?? 'auto';
      if (url.pathname === '/api/airport-atis' && !['auto', 'real', 'vatsim'].includes(source)) {
        res.writeHead(400, headers); res.end(JSON.stringify({ error: 'Invalid ATIS source' })); return;
      }
      const result = url.pathname === '/api/airport-runways' ? readAirportNavdata(icao)
        : url.pathname === '/api/airport-arrival' ? readArrivalNavdata(icao)
        : url.pathname === '/api/airport-atis' ? await departureData.atis(icao, source) : await departureData.weather(icao);
      res.writeHead(200, headers); res.end(JSON.stringify(result)); return;
    }
    const logo = url.pathname.match(/^\/api\/logo\/([A-Z]{3})$/u);
    const logoPath = logo ? airlineLogoPath(logo[1]) : null;
    if (logo && !logoPath) { res.writeHead(404); res.end(); return; }
    const path = logoPath ? logoPath.slice(1) : url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    if (path.split(/[\\/]/u).some(p => p === '..') || path.includes('\0')) { res.writeHead(403); res.end(); return; }
    const file = new URL(path, root);
    if (!file.href.startsWith(root.href)) { res.writeHead(403); res.end(); return; }
    const body = await readFile(fileURLToPath(file));
    const ext = path.slice(path.lastIndexOf('.'));
    res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'Cache-Control': 'no-store, no-cache, must-revalidate' });
    res.end(body);
  } catch (e) {
    res.writeHead(e.code === 'ENOENT' ? 404 : 502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: e.code === 'ENOENT' ? 'Not found' : e.message }));
  }
});
server.listen(port, '0.0.0.0', () => {
  try { cabinPacks.recover(); }
  catch (error) { console.warn('Voice pack recovery failed:', error.code); }
  const boundPort = server.address().port;
  console.log(`AkiEFB ready: http://localhost:${boundPort}\nSame Wi-Fi iPad: http://<PC LAN IP>:${boundPort}`);
});
