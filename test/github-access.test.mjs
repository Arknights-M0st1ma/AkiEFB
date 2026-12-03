import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubAccess, isLocalAccessRequest } from '../src/github-access.mjs';

const repo = 'JapanCoastGuard114514/AkiEFB-manuals';
const privateRepo = { full_name: repo, private: true, permissions: { pull: true } };
const code = { device_code: 'private-device-code', user_code: 'ABCD-EFGH', expires_in: 900, interval: 5 };
const token = { access_token: 'ghu_testAccess', expires_in: 120, refresh_token: 'ghr_testRefresh', refresh_token_expires_in: 3600 };
const response = (body, status = 200) => Response.json(body, { status });

test('device flow waits for GitHub, checks the private repository, and rechecks cached access', async () => {
  let time = 0;
  const results = [
    ['/login/device/code', response(code)],
    ['/login/oauth/access_token', response({ error: 'slow_down', interval: 10 })],
    ['/login/oauth/access_token', response({ error: 'authorization_pending' })],
    ['/login/oauth/access_token', response(token)],
    ['/user', response({ login: 'test-account' })],
    [`/repos/${repo}`, response(privateRepo)],
    [`/repos/${repo}`, response({}, 404)],
  ];
  const auth = createGitHubAccess({ now: () => time, fetcher: async (url, options) => {
    const [path, result] = results.shift();
    assert.equal(new URL(url).pathname, path);
    if (path.startsWith('/login/')) assert.equal(options.body.has('client_secret'), false);
    else assert.equal(options.headers.Authorization, 'Bearer ghu_testAccess');
    return result;
  } });
  assert.deepEqual(await auth.checkAccess(), { status: 401, code: 'sign-in' });
  assert.deepEqual(await auth.start(), {
    state: 'pending', userCode: 'ABCD-EFGH', verificationUrl: 'https://github.com/login/device', retryAfterMs: 5000,
  });
  assert.equal((await auth.poll()).retryAfterMs, 5000);
  time += 5000;
  assert.equal((await auth.poll()).retryAfterMs, 10000);
  time += 10000;
  assert.equal((await auth.poll()).state, 'pending');
  time += 10000;
  assert.deepEqual(await auth.poll(), { state: 'authorized', login: 'test-account' });
  assert.deepEqual(await auth.checkAccess(), { status: 200 });
  time += 30_001;
  assert.deepEqual(await auth.checkAccess(), { status: 403, code: 'repository-access' });
  assert.deepEqual(auth.snapshot(), { state: 'forbidden', login: 'test-account' });
  assert.equal(results.length, 0);
  auth.logout();
  assert.deepEqual(await auth.checkAccess(), { status: 401, code: 'sign-in' });
});

test('a public repository or one without read permission does not grant DOCS access', async () => {
  for (const inaccessible of [
    { ...privateRepo, private: false }, { ...privateRepo, permissions: { pull: false } }, null,
  ]) {
    let time = 0;
    const results = [response(code), response(token), response({ login: 'reader' }),
      inaccessible ? response(inaccessible) : response({}, 404)];
    const auth = createGitHubAccess({ now: () => time, fetcher: async () => results.shift() });
    await auth.start();
    time += 5000;
    assert.deepEqual(await auth.poll(), { state: 'forbidden', login: 'reader' });
    assert.equal((await auth.checkAccess()).status, 403);
  }
});

test('requests to the Windows pilot enforce loopback and a local host header', () => {
  const local = (remoteAddress, host, fetchSite) => isLocalAccessRequest({
    socket: { remoteAddress }, headers: { host, 'sec-fetch-site': fetchSite },
  });
  assert.equal(local('::ffff:127.0.0.1', 'localhost:4173', 'same-origin'), true);
  assert.equal(local('127.0.0.1', '127.0.0.1:4173'), true);
  assert.equal(local('192.168.1.20', 'localhost:4173'), false);
  assert.equal(local('127.0.0.1', 'example.com'), false);
  assert.equal(local('127.0.0.1', 'localhost:4173', 'cross-site'), false);
});

test('a temporary device request failure retries, and a polling timeout keeps the same code', async () => {
  let time = 0, calls = 0;
  const auth = createGitHubAccess({ now: () => time, fetcher: async (_url, options) => {
    calls++;
    if (calls === 2) return response(code);
    if (calls === 4) {
      assert.equal(options.body.get('device_code'), code.device_code);
      return response({ error: 'authorization_pending' });
    }
    throw new DOMException('timed out', 'TimeoutError');
  } });
  assert.equal((await auth.start()).state, 'pending');
  assert.equal(calls, 2);
  time += 5000;
  const status = await auth.poll();
  assert.equal(status.reason, 'timeout');
  assert.equal(status.userCode, code.user_code);
  assert.equal(status.retryAfterMs, 5000);
  time += 5000;
  assert.equal((await auth.poll()).state, 'pending');
  assert.equal(calls, 4);
});

test('exhausted timeouts and an invalid GitHub App have distinct sign-in results', async () => {
  let attempts = 0;
  const offline = createGitHubAccess({ fetcher: async () => {
    attempts++;
    throw new DOMException('timed out', 'TimeoutError');
  } });
  assert.deepEqual(await offline.start(), { state: 'unavailable', reason: 'timeout' });
  assert.equal(attempts, 2);
  const invalid = createGitHubAccess({ fetcher: async () =>
    response({ error: 'incorrect_client_credentials' }, 401) });
  assert.deepEqual(await invalid.start(), { state: 'invalid-client' });
});

test('reopening with a valid saved session only rechecks private repository access', async () => {
  const saved = { login: 'reader', token: 'ghu_existing', expiresAt: 2000, refreshToken: 'ghr_existing', refreshExpiresAt: 9000 };
  const auth = createGitHubAccess({ now: () => 1000, fetcher: async (url, options) => {
    assert.equal(new URL(url).pathname, `/repos/${repo}`);
    assert.equal(options.headers.Authorization, 'Bearer ghu_existing');
    return response(privateRepo);
  } });
  assert.equal((await auth.resume(saved)).state, 'authorized');
  assert.deepEqual(auth.launcherSession(), saved);
});

test('an expired access token refreshes without an app secret and immediately rechecks access', async () => {
  const saved = { login: 'reader', token: 'ghu_existing', expiresAt: 900, refreshToken: 'ghr_existing', refreshExpiresAt: 9000 };
  const auth = createGitHubAccess({ now: () => 1000, fetcher: async (url, options) => {
    if (new URL(url).pathname.endsWith('/access_token')) {
      assert.equal(options.body.get('refresh_token'), saved.refreshToken);
      assert.equal(options.body.get('grant_type'), 'refresh_token');
      assert.equal(options.body.has('client_secret'), false);
      return response(token);
    }
    assert.equal(options.headers.Authorization, 'Bearer ghu_testAccess');
    return response(privateRepo);
  } });
  assert.equal((await auth.resume(saved)).state, 'authorized');
  assert.deepEqual(auth.launcherSession(), {
    login: 'reader', token: token.access_token, expiresAt: 121000,
    refreshToken: token.refresh_token, refreshExpiresAt: 3601000,
  });
});

test('a temporary authorization outage keeps rotated credentials but leaves the launcher locked', async () => {
  const saved = { login: 'reader', token: 'ghu_existing', expiresAt: 900, refreshToken: 'ghr_existing', refreshExpiresAt: 9000 };
  const auth = createGitHubAccess({ now: () => 1000, fetcher: async url => {
    if (new URL(url).pathname.endsWith('/access_token')) return response(token);
    return response({}, 503);
  } });
  const result = await auth.resume(saved);
  assert.equal(result.state, 'unavailable');
  assert.equal(result.renewed.refreshToken, token.refresh_token);
  assert.equal(auth.launcherSession(), null);
});

test('revoked repository access rejects a saved sign-in', async () => {
  const auth = createGitHubAccess({ now: () => 1000, fetcher: async () => response({}, 404) });
  assert.equal((await auth.resume({ login: 'reader', token: 'ghu_existing', expiresAt: 2000 })).state, 'forbidden');
  assert.equal(auth.launcherSession(), null);
});
