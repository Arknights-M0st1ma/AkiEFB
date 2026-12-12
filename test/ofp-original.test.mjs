import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAppDataStore } from '../src/appdata-store.mjs';
import { createOfpOriginals } from '../src/ofp-original.mjs';
import { fetchSimBrief } from '../src/simbrief.mjs';

const directory = 'https://www.simbrief.com/ofp/flightplans/';
const link = 'VHHHRJTT_PDF_1765100000.pdf';
const html = '  <pre>\r\n  TEST   航班 &amp; 1\r\n</pre>  \n';
const sample = () => ({
  origin: { icao_code: 'VHHH' }, destination: { icao_code: 'RJTT' },
  params: { time_generated: '1765100000' }, general: { flight_number: '123', release: '1' },
  text: { plan_html: html }, files: { directory, pdf: { link } },
});
async function isolated(t) {
  const dir = await mkdtemp(join(tmpdir(), 'akiefb-ofp-original-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('SimBrief import pins the exact original outside the plan, per pilot and release, across restarts', async t => {
  const dir = await isolated(t);
  const docs = createOfpOriginals({ dir });
  const raw = sample();
  delete raw.files;
  const load = pilotId => fetchSimBrief({
    pilotId, fetcher: async () => Response.json(raw), preserveOriginal: docs.capture,
  });
  const first = await load('123');
  assert.equal(JSON.stringify(first).includes('航班'), false);
  assert.deepEqual(first.originalOfp, (await load('123')).originalOfp);
  assert.notEqual(first.originalOfp.key, (await load('234')).originalOfp.key);
  raw.general.release = '2';
  const second = await load('123');
  assert.notEqual(first.originalOfp.key, second.originalOfp.key);
  const store = createAppDataStore({ dir });
  await store.saveOfp({ plan: first, pilotId: '123' });
  await store.saveOfp({ plan: second, pilotId: '123' });
  const saved = createAppDataStore({ dir });
  assert.equal((await saved.listSavedOfps()).length, 2);
  const entry = await saved.getSavedOfp(first.originalOfp.key);
  entry.plan.planned.route = 'CHANGED';
  const fresh = createOfpOriginals({ dir });
  assert.deepEqual(await fresh.read(entry.plan.originalOfp), { format: 'html', html });
  assert.equal(await fresh.read(undefined), null);
  assert.equal(await fresh.read({ key: '../other-user' }), null);
  const orphan = join(dir, 'ofp-originals', first.originalOfp.key + '.json');
  await utimes(orphan, 0, 0);
  await fresh.prune(new Set([second.originalOfp.key]));
  assert.equal(await fresh.read(first.originalOfp), null);
  assert.deepEqual(await fresh.read(second.originalOfp), { format: 'html', html });
});

test('original PDF stays byte-identical, is fetched once, and remains available offline alongside original HTML', async t => {
  const dir = await isolated(t);
  const bytes = Buffer.from('%PDF-1.7\n\0\xfe\xff\n%%EOF\n', 'latin1');
  const requests = [];
  const docs = createOfpOriginals({ dir, fetcher: async (url, options) => {
    requests.push({ url, options });
    return new Response(bytes);
  } });
  const original = await docs.capture({ ...sample(), files: undefined, fms_downloads: sample().files }, '123');
  assert.equal(requests.length, 0);
  const [a, b] = await Promise.all([docs.read(original), docs.read(original, 'pdf')]);
  assert.equal(a.format, 'pdf');
  assert.deepEqual(a, b);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, directory + link);
  assert.equal(requests[0].options.redirect, 'error');
  assert.ok(requests[0].options.signal instanceof AbortSignal);
  assert.deepEqual(await readFile(a.path), bytes);
  const offline = createOfpOriginals({ dir, fetcher: async () => { throw Error('offline'); } });
  assert.deepEqual(await offline.read(original), a);
  assert.deepEqual(await offline.read(original, 'html'), { format: 'html', html });
});

test('invalid links and absent originals never trigger network access or block importing the flight', async t => {
  const dir = await isolated(t);
  let calls = 0;
  const docs = createOfpOriginals({ dir, fetcher: async () => { calls++; } });
  for (const url of ['http://127.0.0.1/a.pdf', 'https://www.simbrief.com.example.com/ofp/flightplans/a.pdf',
    'https://www.simbrief.com@localhost/ofp/flightplans/a.pdf', directory + '../other.pdf',
    directory + '%2e%2e%2fother.pdf', directory + 'a.pdf?proxy=1', directory + 'latest.pdf', 'file:///tmp/a.pdf']) {
    const original = await docs.capture({ text: { plan_html: html }, files: { pdf: { link: url } } }, '123');
    assert.deepEqual(await docs.read(original), { format: 'html', html });
  }
  assert.equal(calls, 0);
  assert.equal(await docs.capture({ text: { plan_html: ' ' } }, '123'), null);
  assert.equal(await docs.capture({ text: { plan_html: 'X'.repeat(4 * 1024 * 1024 + 1) } }, '123'), null);
  const plan = await fetchSimBrief({
    pilotId: '123', fetcher: async () => Response.json(sample()), preserveOriginal: async () => { throw Error('disk full'); },
  });
  assert.equal(plan.flight.origin, 'VHHH');
  assert.equal(plan.originalOfp, undefined);
});

test('timeout, redirects, failed, oversized and partial PDFs fall back to the same release without retry loops', async t => {
  const dir = await isolated(t);
  const failures = [
    async () => Response.redirect('https://example.com'),
    async () => new Response('busy', { status: 503 }),
    async () => new Response('%PDF-\n%%EOF', { headers: { 'content-length': String(30 * 1024 * 1024) } }),
    async () => new Response('%PDF-1.7\ntruncated'),
    async () => new Response('<html>unexpected content</html>'),
    async (url, { signal }) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response('%PDF-1.7\n%%EOF')), 250);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); });
    }),
  ];
  for (const failure of failures) {
    let attempts = 0;
    const docs = createOfpOriginals({ dir, timeoutMs: 15, fetcher: (...args) => { attempts++; return failure(...args); } });
    const original = await docs.capture(sample(), '123');
    assert.deepEqual(await docs.read(original), { format: 'html', html });
    assert.equal(await docs.read(original, 'pdf'), null);
    assert.equal(attempts, 1);
  }
});
