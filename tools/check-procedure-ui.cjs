// Optional smoke check. Run with Node 24 from the repo root with Playwright on the module path.
// Uses Edge on Windows or Playwright's bundled Chromium elsewhere. No bridge, saved OFPs or navdata.
const assert = require('node:assert/strict');
const { resolve, sep } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const origin = 'http://akiefb.invalid';
const load = file => import(pathToFileURL(resolve(file)).href);
const fix = (ident, longitude, viaAirway) => ({ ident, latitude: 35, longitude, viaAirway });
const plan = {
  flight: {
    airline: { icao: 'JAL', callsign: 'JAL1234' }, aircraft: 'A21N', route: 'DEPA1 LUMEN DCT NIVOR WEST3',
    origin: 'AAAA', originLatitude: 35, originLongitude: 130,
    destination: 'BBBB', destinationLatitude: 35, destinationLongitude: 134,
    departureRunway: '34R', sid: 'DEPA1', sidTransition: 'LUMEN',
    arrivalRunway: '24L', arrivalApproach: 'ILS Z', star: 'WEST3', starTransition: 'NIVOR',
  },
  airac: '2612', generatedUnix: 1720000000, release: 1, weather: [], alternates: [],
  planned: {
    fuel: {}, weights: {}, weightUnit: 'kg', times: { offBlockUnix: 1720001000, onBlockUnix: 1720008000 },
    navlog: [fix('OLD', 130.1, 'DEPA1'), fix('LUMEN', 130.5, 'LUMEN'), fix('MID', 132, 'J1'),
      fix('NIVOR', 133.4, 'J1'), fix('OLL', 133.7, 'WEST3'), fix('BBBB', 134, 'ILS Z 24L')],
  },
};

const departure = {
  runways: ['34R'], allSids: ['DEPA1', 'DEP2'], sids: { '34R': ['DEPA1', 'DEP2'] },
  procedures: [
    { sid: 'DEPA1', runways: ['34R'], transitions: ['LUMEN', 'SOUTH'] },
    { sid: 'DEP2', runways: ['34R'], transitions: [] },
  ],
};
const arrival = {
  runways: ['24L', '24R'], frequencies: [], allStars: ['WEST3', 'EAST2', 'BOTH1', 'PART1'],
  stars: { '24L': ['WEST3', 'EAST2', 'BOTH1', 'PART1'], '24R': ['WEST3'] },
  starProcedures: [
    { star: 'WEST3', runways: ['24L', '24R'], transitions: ['NIVOR', 'NORTH'] },
    ...['EAST2', 'BOTH1', 'PART1'].map(star => ({ star, runways: ['24L'], transitions: [] })),
  ],
  approaches: [
    { label: 'ILS Z 24L', type: 'ILS', suffix: 'Z', runway: '24L', transitions: ['ROSEL', 'MAVEN'] },
    { label: 'VOR 24L', type: 'VOR', runway: '24L', transitions: [] },
    { label: 'ILS 24R', type: 'ILS', runway: '24R', transitions: [] },
  ],
};

const leg = (ident, lon, lat = 35) => ({ ident, at: [lon, lat], type: 'TF', connect: true });
function preview({ side, runway }) {
  const dep = side === 'departure';
  const data = dep ? departure : arrival;
  const lon = dep ? 130 : 134;
  const rows = dep ? data.procedures : data.starProcedures;
  const procedures = rows.filter(row => row.runways.includes(runway)).map(row => ({
    name: row.sid || row.star, kind: dep ? 'sid' : 'star', runways: row.runways,
    legs: dep ? [leg('RW34R', 130), leg('TURN', 130.2, 35.15)] : [leg('JOIN', 133.6), leg('ROSEL', 133.8, 35.1)],
    transitions: Object.fromEntries(row.transitions.map((name, i) => [name, dep
      ? [leg('TURN', 130.2, 35.15), leg(name, 130.5, 35 - i * .1)]
      : [leg(name, 133.4, 35 + i * .1), leg('JOIN', 133.6)]])),
  }));
  for (const row of procedures) {
    if (row.name === 'BOTH1' || row.name === 'PART1') row.legs.unshift(leg('NIVOR', 133.4));
    if (row.name === 'PART1') row.legs[2] = leg('ELSE', 133.8, 35.15);
  }
  const approaches = (data.approaches || []).filter(row => row.runway === runway).map(row => ({
    ...row, legs: [leg('FAF', 133.9), leg('RW' + runway, 134)],
    vias: Object.fromEntries(row.transitions.map(name => [name, [leg(name, 133.8, 35.1), leg('FAF', 133.9)]])),
  }));
  const runways = data.runways.map(ident => ({ ident, ends: [[lon, 35], [lon - .01, 35.02]] }));
  return { status: 'ready', procedures, approaches, runways, airport: { lon, lat: 35 }, ils: {} };
}

function chart(query) {
  const { procedures, approaches, runways } = preview(query);
  const procedure = procedures.find(row => row.name === query.procedure);
  const approach = approaches.find(row => [query.approach, query.approach + ' ' + query.runway].includes(row.label));
  const paths = [];
  const add = (kind, label, legs) => { if (legs) paths.push({ kind, label, legs }); };
  const transition = () => add('transition', query.transition, procedure?.transitions[query.transition]);
  if (query.side === 'arrival') transition();
  if (procedure) add(procedure.kind, procedure.name, procedure.legs);
  if (query.side === 'departure') transition();
  if (approach) {
    add('approach-transition', query.via, approach.vias[query.via]);
    add('approach', approach.label, approach.legs);
  }
  const runway = runways.find(row => row.ident === query.runway);
  return { status: 'ready', paths, runway, unresolved: [], missed: [] };
}

async function mockBridge(page, plan) {
  const { resolveDeparture, resolveArrival } = await load('src/navlog-procedures.mjs');
  const { withProcedures } = await load('public/navlog-procedures.js');
  const { navlogKey, navlogSignature } = await load('public/navlog-model.js');
  const navlog = { flightKey: navlogKey(plan), signature: navlogSignature(plan), records: {}, route: {} };
  const status = { bridgeId: 'offline', flightId: 'demo', simulator: 'msfs2024', connection: 'disconnected', navlog };
  const root = resolve('public') + sep;
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    const query = Object.fromEntries(url.searchParams);
    if (!path.startsWith('/api/')) {
      const file = resolve(root, path === '/' ? 'index.html' : path.slice(1));
      return file.startsWith(root) ? route.fulfill({ path: file }) : route.abort();
    }
    const json = data => route.fulfill({ json: data });
    switch (path) {
      case '/api/status': return json({ version: '0.18.99', bootId: 'offline' });
      case '/api/manuals': return json([]);
      case '/api/bridge-settings': return json({ simbriefPilotId: '9999' });
      case '/api/simbrief': return json({ bridgeId: 'offline', flight: { id: 'demo', pilotId: '9999', plan } });
      case '/api/xplane/events': return route.fulfill({
        contentType: 'text/event-stream', body: 'retry: 600000\ndata: ' + JSON.stringify(status) + '\n\n',
      });
      case '/api/airport-runways':
      case '/api/airport-arrival': {
        const data = path.endsWith('runways') ? departure : arrival;
        const runwayDetails = Object.fromEntries(data.runways.map(id => [id, { headingTrue: parseInt(id) * 10 }]));
        return json({ ...data, airac: '2611', status: 'ready', runwayDetails });
      }
      case '/api/airport-atis': return json(query.icao === 'BBBB'
        ? { source: 'VATSIM', reports: [{ kind: 'ARR', text: 'ARR RWY 24L. RWY 24R CLSD.' }] }
        : { reports: [] });
      case '/api/airport-procedure-preview': return json(preview(query));
      case '/api/chart': return json({ status: 'ready', layers: {}, incomplete: [] });
      case '/api/chart/procedures': return json(chart(query));
      case '/api/vatsim/traffic': return json({ updatedAt: Date.now(), pilots: [] });
      case '/api/xplane/navlog': {
        const { action, clearance } = request.postDataJSON();
        if (action === 'departure') navlog.departure = resolveDeparture(plan.flight, clearance, chart);
        if (action === 'arrival') navlog.arrival = resolveArrival(plan.flight, clearance, chart);
        navlog.signature = navlogSignature(withProcedures(plan, navlog.departure, navlog.arrival));
        return json(status);
      }
      default: return json({});
    }
  });
}

async function exercise(browser, theme, touch, viewport) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const imported = structuredClone(plan);
  await mockBridge(page, imported);
  await page.addInitScript(preference => {
    localStorage.setItem('akiefb-airline-theme', JSON.stringify(preference));
    localStorage.setItem('akiefb-update-tour:0.18.99', 'true');
  }, theme);

  const locate = selector => page.locator(selector);
  const click = selector => touch ? locate(selector).tap() : locate(selector).click();
  const open = view => click('.bottom-nav [data-view="' + view + '"]');
  const stage = name => locate('.proc-step-btn[data-stage="' + name + '"][aria-selected="true"]:visible').waitFor();
  const card = id => '.proc-card[data-id="' + id + '"]:visible';
  async function choose(id) {
    const title = card(id) + ' .proc-card-title';
    if (touch) {
      await click(title);
      await locate(card(id) + '.is-focused .proc-btn-apply:enabled').waitFor();
    }
    await click(title);
  }
  async function checkFields(side, values) {
    const fields = await locate('#' + side + '-clearance-form').evaluate((form, names) =>
      Object.fromEntries(names.map(name => [name, form.elements[name].value])), Object.keys(values));
    assert.deepEqual(fields, values);
  }

  try {
    await page.goto(origin);
    await locate('#app-loader').waitFor({ state: 'detached' });
    assert.equal(await locate('html').getAttribute('data-theme-tone'), theme === 'original' ? null : theme);
    const dep = { rwy: '34R', sid: 'DEPA1', trans: 'SOUTH' };
    const arr = { rwy: '24L', app: 'ILS Z 24L', star: 'WEST3', via: 'ROSEL', trans: 'NORTH' };
    await open('departure');
    await click('#dep-runway-list [value="34R"]');
    await stage('sid');
    await checkFields('dep', { rwy: '34R', sid: '' });
    assert.equal(await locate('.proc-card.is-active:visible').count(), 0);
    assert.equal(await locate('.proc-card:visible').first().getAttribute('data-id'), dep.sid);
    const advice = id => locate(card(id) + ' .is-suggested').waitFor();
    const badges = id => locate(card(id) + ' .proc-tag').allTextContents();
    await advice(dep.sid);
    assert.deepEqual(await badges('DEP2'), []);
    if (!touch) {
      await locate(card(dep.sid) + ' .proc-card-title').hover();
      await locate('.proc-detail-pane:visible .proc-detail-title').filter({ hasText: 'DEPA1 · LUMEN' }).waitFor();
      await checkFields('dep', { sid: '', trans: '' });
    }
    assert.match(await locate('.proc-advice:visible').innerText(), /2612.*2611/);
    await choose(dep.sid);
    await stage('trans');
    await advice('LUMEN');
    assert.deepEqual(await badges('SOUTH'), []);
    await choose(dep.trans);
    await stage('review');
    await checkFields('dep', dep);

    // Portrait regression: a hover preview must not displace the row under the mouse.
    await click('.proc-review-row[data-stage="sid"]:visible');
    await locate(card(dep.sid) + '.is-active').waitFor();
    await choose(dep.sid);
    await stage('trans');
    await checkFields('dep', dep);
    await click('.proc-step-btn[data-stage="sid"]:visible');
    await choose('DEP2');
    await stage('review');
    await checkFields('dep', { sid: 'DEP2', trans: '' });
    await click('.proc-list-footer button:visible:text-is("Undo")');
    await checkFields('dep', dep);

    await open('arrival');
    await locate('#arr-runway-list [value="24R"] [data-restricted="true"]').waitFor();
    for (const mode of ['metar', 'eta', 'auto']) {
      await click('[data-wind="' + mode + '"]');
      assert.equal(await locate('[data-wind][aria-pressed="true"]').getAttribute('data-wind'), mode);
    }
    await click('#arr-runway-list [value="24L"]');
    await stage('app');
    assert.equal(await locate('.proc-card.is-active:visible').count(), 0);
    for (const name of ['app', 'star', 'via', 'trans']) {
      await stage(name);
      if (name !== 'app') await advice(name === 'trans' ? 'NIVOR' : arr[name]);
      if (name === 'star') {
        assert.deepEqual(await badges('WEST3'), ['SUGGESTED']);
        assert.deepEqual(await badges('BOTH1'), ['MATCH']);
        assert.deepEqual(await badges('PART1'), ['ENTRY']);
        assert.deepEqual(await badges('EAST2'), []);
      }
      await choose(arr[name]);
    }
    await stage('review');
    await checkFields('arr', arr);
    await locate('.proc-detail-pane:visible').getByText('ROSEL', { exact: true }).waitFor();
    await click('#arr-runway-list [value="24R"]');
    await checkFields('arr', { ...arr, rwy: '24R', app: '', via: '' });
    await click('.proc-step-btn[data-stage="trans"]:visible');
    await stage('trans');
    assert.match(await locate('.proc-advice:visible').innerText(), /24R restricted/);
    assert.equal(await locate('.is-suggested:visible').count(), 0);
    await click('.proc-list-footer button:visible:text-is("Undo")');
    await checkFields('arr', arr);

    await page.reload();
    await locate('#app-loader').waitFor({ state: 'detached' });
    await checkFields('dep', dep);
    await checkFields('arr', arr);
    await open('plan');
    for (const fix of ['TURN', 'MID', 'JOIN', 'ROSEL', 'FAF']) {
      await locate('#log-rows').filter({ hasText: fix }).waitFor();
    }
    await open('chart');
    await click('#chart-route-toggle');
    for (const fix of ['TURN', 'MID', 'JOIN', 'ROSEL', 'FAF']) {
      await locate('#chart-route-points').filter({ hasText: fix }).waitFor();
    }
    // A re-dispatch may change only the release number. Both plans must
    // keep separate saved choices regardless of localStorage key order.
    async function reloadRelease(release) {
      imported.release = release;
      await page.reload();
      await locate('#app-loader').waitFor({ state: 'detached' });
      await open('departure');
    }
    await reloadRelease(2);
    await checkFields('dep', { rwy: '', sid: '', trans: '' });
    await checkFields('arr', { rwy: '', app: '', star: '', trans: '', via: '' });
    await click('#dep-runway-list [value="34R"]');
    await advice(dep.sid);
    await choose('DEP2');
    await stage('review');
    await checkFields('dep', { sid: 'DEP2', trans: '' });
    await reloadRelease(1);
    await checkFields('dep', dep);
    await checkFields('arr', arr);
    await reloadRelease(2);
    await checkFields('dep', { sid: 'DEP2', trans: '' });
    assert.deepEqual(errors, []);
    console.log('PASS', theme, touch ? 'touch' : 'mouse', viewport);
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({
    headless: true, channel: process.platform === 'win32' ? 'msedge' : undefined,
    args: ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  try {
    for (const theme of ['original', 'day', 'night']) {
      for (const touch of [false, true]) {
        const sizes = [{ width: 1194, height: 834 }, { width: 834, height: 1194 }];
        await Promise.all(sizes.map(size => exercise(browser, theme, touch, size)));
      }
    }
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
