import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createNavigraph, navigraphCredentials, tokenClaims } from '../src/navigraph.mjs';

const credentials = { clientId: 'akiefb-test', clientSecret: 'secret' };
const jwt = claims => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function fixture(t, respond) {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-navigraph-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const directory = pathToFileURL(folder + '/');
  const requests = [];
  const queue = [];
  let clock = 1_000_000;
  const fetcher = async (url, options = {}) => {
    const form = options.body ? Object.fromEntries(new URLSearchParams(options.body)) : {};
    const request = { url: String(url), method: options.method ?? 'GET', form, headers: options.headers ?? {} };
    requests.push(request);
    return respond(request, requests);
  };
  const timers = { set: (fn, ms) => { queue.push({ fn, ms }); return queue.length; }, clear: () => {} };
  const make = (extra = {}) => createNavigraph({ directory, credentials, fetcher, now: () => clock, timers, ...extra });
  return {
    folder, requests, queue, make,
    tick: async () => { const next = queue.shift(); await next.fn(); return next.ms; },
    advance: ms => { clock += ms; },
  };
}

test('device sign-in polls with PKCE, honours slow_down and stores a single-use refresh token', async t => {
  let polls = 0;
  const f = fixture(t, request => {
    if (request.url.endsWith('/connect/deviceauthorization')) {
      return json(200, { device_code: 'DEV', user_code: 'ABCD-1234', verification_uri: 'https://navigraph.com/code',
        verification_uri_complete: 'https://navigraph.com/code?code=ABCD-1234', expires_in: 600, interval: 5 });
    }
    if (request.url.endsWith('/connect/token')) {
      polls++;
      if (polls === 1) return json(400, { error: 'authorization_pending' });
      if (polls === 2) return json(400, { error: 'slow_down' });
      return json(200, { access_token: jwt({ subscriptions: ['fmsdata', 'charts'], scope: ['openid', 'amdb'] }), refresh_token: 'R1', expires_in: 3600 });
    }
    if (request.url.endsWith('/connect/userinfo')) return json(200, { preferred_username: 'aki' });
    return json(404, {});
  });
  const navigraph = f.make();
  const started = await navigraph.login();
  assert.equal(started.state, 'pending');
  assert.equal(started.code.userCode, 'ABCD-1234');
  const authorize = f.requests[0];
  assert.equal(authorize.form.code_challenge_method, 'S256');
  assert.match(authorize.form.scope, /\bamdb\b/u);
  assert.match(authorize.form.scope, /\boffline_access\b/u);

  assert.equal(await f.tick(), 5000);
  assert.equal(await f.tick(), 5000);
  assert.equal(await f.tick(), 10000, 'slow_down adds five seconds');
  const poll = f.requests.find(request => request.form.grant_type === 'urn:ietf:params:oauth:grant-type:device_code');
  assert.equal(poll.form.device_code, 'DEV');
  assert.equal(createHash('sha256').update(poll.form.code_verifier).digest('base64url'), authorize.form.code_challenge);

  const status = await navigraph.status();
  assert.equal(status.state, 'signed-in');
  assert.equal(status.user, 'aki');
  assert.deepEqual(status.subscriptions, ['fmsdata', 'charts']);
  assert.equal(status.code, null);
  const saved = JSON.parse(readFileSync(join(f.folder, 'navigraph-token.json'), 'utf8'));
  assert.equal(saved.refreshToken, 'R1');
});

test('declined and expired sign-ins end with a message', async t => {
  const f = fixture(t, request => request.url.endsWith('/connect/deviceauthorization')
    ? json(200, { device_code: 'DEV', user_code: 'CODE', expires_in: 600, interval: 5 })
    : json(400, { error: 'access_denied' }));
  const navigraph = f.make();
  await navigraph.login();
  await f.tick();
  const status = await navigraph.status();
  assert.equal(status.state, 'signed-out');
  assert.match(status.error, /declined/u);

  await navigraph.login();
  f.advance(601_000);
  await f.tick();
  assert.match((await navigraph.status()).error, /expired/u);
});

test('access tokens refresh before expiry and keep the newest refresh token', async t => {
  let issued = 1;
  const f = fixture(t, request => {
    if (request.form.grant_type === 'refresh_token') {
      issued++;
      return json(200, { access_token: jwt({ n: issued }), refresh_token: 'R' + issued, expires_in: 3600 });
    }
    return json(404, {});
  });
  writeFileSync(join(f.folder, 'navigraph-token.json'), JSON.stringify({ accessToken: 'old', refreshToken: 'R1', expiresAt: 1_000_000 + 30_000 }));
  const navigraph = f.make();
  const token = await navigraph.accessToken();
  assert.equal(tokenClaims(token).n, 2);
  assert.equal(f.requests[0].form.refresh_token, 'R1');
  assert.equal(await navigraph.accessToken(), token, 'a fresh token is reused');
  f.advance(3600_000);
  await navigraph.accessToken();
  assert.equal(f.requests[1].form.refresh_token, 'R2', 'single-use refresh tokens are rotated');
  assert.equal(JSON.parse(readFileSync(join(f.folder, 'navigraph-token.json'), 'utf8')).refreshToken, 'R3');
});

test('a rejected refresh signs out and removes the stored session', async t => {
  const f = fixture(t, () => json(400, { error: 'invalid_grant' }));
  writeFileSync(join(f.folder, 'navigraph-token.json'), JSON.stringify({ accessToken: 'old', refreshToken: 'R1', expiresAt: 0 }));
  const navigraph = f.make();
  await assert.rejects(navigraph.accessToken(), error => error.code === 'signed-out');
  assert.equal((await navigraph.status()).state, 'signed-out');
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(existsSync(join(f.folder, 'navigraph-token.json')), false);
});

test('AMDB requests carry the bearer token, retry once after 401 and map 404 and 403', async t => {
  let amdbCalls = 0;
  const f = fixture(t, request => {
    if (request.form.grant_type === 'refresh_token') return json(200, { access_token: 'fresh', refresh_token: 'R2', expires_in: 3600 });
    if (request.url.includes('/v1/VHHH')) {
      amdbCalls++;
      return amdbCalls === 1 ? json(401, {}) : json(200, { taxiwayelement: { type: 'FeatureCollection', features: [] } });
    }
    if (request.url.includes('/v1/ZZZZ')) return json(404, {});
    if (request.url.includes('/v1/EGLL')) return json(403, {});
    return json(500, {});
  });
  writeFileSync(join(f.folder, 'navigraph-token.json'), JSON.stringify({ accessToken: 'current', refreshToken: 'R1', expiresAt: 1_000_000 + 3600_000 }));
  const navigraph = f.make();
  const layout = await navigraph.amdb('VHHH', ['taxiwayelement', 'runwayelement']);
  assert.deepEqual(layout, { taxiwayelement: { type: 'FeatureCollection', features: [] } });
  const [first, , retry] = f.requests;
  const url = new URL(first.url);
  assert.equal(url.searchParams.get('include'), 'taxiwayelement,runwayelement');
  assert.equal(url.searchParams.get('projection'), 'EPSG:4326');
  assert.equal(first.headers.Authorization, 'Bearer current');
  assert.equal(retry.headers.Authorization, 'Bearer fresh');
  assert.equal(await navigraph.amdb('ZZZZ', ['taxiwayelement']), null);
  await assert.rejects(navigraph.amdb('EGLL', ['taxiwayelement']), error => error.code === 'no-access');
});

test('without client credentials nothing is sent to Navigraph', async t => {
  const f = fixture(t, () => { throw new Error('no network expected'); });
  const navigraph = f.make({ credentials: null });
  assert.equal((await navigraph.status()).configured, false);
  await assert.rejects(navigraph.login(), error => error.code === 'not-configured');
  await assert.rejects(navigraph.amdb('VHHH', ['taxiwayelement']), error => error.code === 'not-configured');
  assert.equal(f.requests.length, 0);
});

test('client credentials come from the environment or the local client file', t => {
  const folder = mkdtempSync(join(tmpdir(), 'akiefb-navigraph-client-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'navigraph-client.json');
  assert.equal(navigraphCredentials({ env: {}, file }), null);
  writeFileSync(file, JSON.stringify({ clientId: ' id ', clientSecret: 'secret' }));
  assert.deepEqual(navigraphCredentials({ env: {}, file }), { clientId: 'id', clientSecret: 'secret' });
  assert.deepEqual(navigraphCredentials({ env: { NAVIGRAPH_CLIENT_ID: 'env', NAVIGRAPH_CLIENT_SECRET: 's' }, file }), { clientId: 'env', clientSecret: 's' });
});
