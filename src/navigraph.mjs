// Navigraph sign-in (OAuth device authorization with PKCE) and AMDB airport layouts.
// The PC signs in once; the iPad only sees the sign-in code and the cleaned layout data.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';

const SCOPES = 'openid userinfo offline_access amdb';
const identityRoot = () => (process.env.NAVIGRAPH_IDENTITY_URL || 'https://identity.api.navigraph.com').replace(/\/+$/u, '');
const amdbRoot = () => (process.env.NAVIGRAPH_AMDB_URL || 'https://amdb.api.navigraph.com/v1').replace(/\/+$/u, '');

export class NavigraphError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Navigraph issues client credentials to each developer (dev@navigraph.com). They are read from
 * NAVIGRAPH_CLIENT_ID / NAVIGRAPH_CLIENT_SECRET or from `.local/navigraph-client.json`.
 */
export function navigraphCredentials({ env = process.env, file } = {}) {
  const valid = value => typeof value === 'string' && value.trim().length > 0;
  if (valid(env.NAVIGRAPH_CLIENT_ID) && valid(env.NAVIGRAPH_CLIENT_SECRET)) {
    return { clientId: env.NAVIGRAPH_CLIENT_ID.trim(), clientSecret: env.NAVIGRAPH_CLIENT_SECRET.trim() };
  }
  if (!file) return null;
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (valid(saved?.clientId) && valid(saved?.clientSecret)) return { clientId: saved.clientId.trim(), clientSecret: saved.clientSecret.trim() };
  } catch { /* No client file. */ }
  return null;
}

/** Reads JWT claims for display only; Navigraph validates the token on every API call. */
export function tokenClaims(token) {
  try {
    const claims = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' ? claims : {};
  } catch {
    return {};
  }
}

const list = value => Array.isArray(value) ? value.filter(item => typeof item === 'string')
  : typeof value === 'string' ? value.split(/\s+/u).filter(Boolean) : [];

export function createNavigraph({ directory, credentials, fetcher = fetch, now = Date.now, timers = { set: setTimeout, clear: clearTimeout } }) {
  const tokenFile = new URL('navigraph-token.json', directory);
  let session = null;
  let pending = null;
  let lastError = null;
  let loading = null;
  let refreshing = null;
  let saving = Promise.resolve();
  const listeners = new Set();

  function changed() { for (const listener of listeners) listener(); }

  function load() {
    loading ??= readFile(tokenFile, 'utf8').then(text => {
      const saved = JSON.parse(text);
      if (typeof saved?.refreshToken === 'string' && saved.refreshToken) session = saved;
    }).catch(() => {});
    return loading;
  }

  function save() {
    const snapshot = session ? JSON.stringify(session) : null;
    saving = saving.catch(() => {}).then(async () => {
      if (!snapshot) { await rm(tokenFile, { force: true }); return; }
      await mkdir(directory, { recursive: true });
      const temp = new URL('navigraph-token.tmp', directory);
      await writeFile(temp, snapshot, { mode: 0o600 });
      await rename(temp, tokenFile);
    });
    return saving;
  }

  async function post(path, form) {
    const response = await fetcher(identityRoot() + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(15000),
    });
    let body = {};
    try { body = await response.json(); } catch { /* Non-JSON error page. */ }
    return { status: response.status, ok: response.ok, body: body && typeof body === 'object' ? body : {} };
  }

  function accept(body) {
    const claims = tokenClaims(body.access_token);
    session = {
      accessToken: body.access_token,
      // Navigraph refresh tokens are single-use: always keep the newest one.
      refreshToken: body.refresh_token || session?.refreshToken,
      expiresAt: now() + Math.max(60, Number(body.expires_in) || 3600) * 1000,
      subscriptions: list(claims.subscriptions),
      scopes: list(claims.scope),
      user: session?.user ?? null,
    };
  }

  async function userName() {
    try {
      const response = await fetcher(identityRoot() + '/connect/userinfo', {
        headers: { Authorization: `Bearer ${session.accessToken}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) return null;
      const info = await response.json();
      const name = info?.preferred_username || info?.name;
      return typeof name === 'string' ? name.slice(0, 64) : null;
    } catch {
      return null;
    }
  }

  function client() {
    if (!credentials) throw new NavigraphError('not-configured', 'Navigraph sign-in is not set up on this PC.');
    return { client_id: credentials.clientId, client_secret: credentials.clientSecret };
  }

  function schedule(attempt) {
    attempt.timer = timers.set(() => poll(attempt).catch(error => {
      if (pending === attempt) pending = null;
      lastError = `Navigraph sign-in failed (${error.message}).`;
      changed();
    }), attempt.interval);
  }

  async function poll(attempt) {
    if (pending !== attempt) return;
    if (now() >= attempt.expiresAt) {
      pending = null;
      lastError = 'The sign-in code expired. Start again.';
      changed();
      return;
    }
    let result;
    try {
      result = await post('/connect/token', {
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: attempt.deviceCode, code_verifier: attempt.verifier, scope: SCOPES, ...client(),
      });
    } catch {
      if (pending === attempt) schedule(attempt);
      return;
    }
    if (pending !== attempt) return;
    if (result.ok && result.body.access_token) {
      pending = null;
      session = null;
      accept(result.body);
      lastError = null;
      session.user = await userName();
      await save();
      changed();
      return;
    }
    const error = result.body.error;
    if (error === 'authorization_pending') { schedule(attempt); return; }
    if (error === 'slow_down') { attempt.interval += 5000; schedule(attempt); return; }
    pending = null;
    lastError = error === 'access_denied' ? 'Sign-in was declined on Navigraph.'
      : error === 'expired_token' ? 'The sign-in code expired. Start again.'
        : `Navigraph sign-in failed (${error || 'HTTP ' + result.status}).`;
    changed();
  }

  function cancel() {
    if (pending) timers.clear(pending.timer);
    pending = null;
  }

  async function login() {
    const credentialsForm = client();
    if (pending && pending.expiresAt - now() > 30000) return status();
    cancel();
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const result = await post('/connect/deviceauthorization', {
      ...credentialsForm, scope: SCOPES, code_challenge: challenge, code_challenge_method: 'S256',
    });
    const body = result.body;
    if (!result.ok || typeof body.device_code !== 'string' || typeof body.user_code !== 'string') {
      throw new NavigraphError('login-failed', `Navigraph did not start sign-in (${body.error_description || body.error || 'HTTP ' + result.status}).`);
    }
    pending = {
      deviceCode: body.device_code, verifier, userCode: body.user_code,
      uri: typeof body.verification_uri === 'string' ? body.verification_uri : 'https://navigraph.com/code',
      uriComplete: typeof body.verification_uri_complete === 'string' ? body.verification_uri_complete : null,
      expiresAt: now() + Math.max(60, Number(body.expires_in) || 600) * 1000,
      interval: Math.max(5, Number(body.interval) || 5) * 1000,
    };
    lastError = null;
    schedule(pending);
    return status();
  }

  async function logout() {
    cancel();
    await load();
    session = null;
    lastError = null;
    await save();
    changed();
  }

  function refresh() {
    refreshing ??= (async () => {
      const result = await post('/connect/token', { grant_type: 'refresh_token', refresh_token: session.refreshToken, ...client() });
      if (result.ok && result.body.access_token) {
        accept(result.body);
        await save();
        return;
      }
      if (result.status === 400 || result.status === 401) {
        session = null;
        lastError = 'Navigraph ended the session. Sign in again.';
        await save();
        changed();
        throw new NavigraphError('signed-out', lastError);
      }
      throw new NavigraphError('navigraph-unavailable', `Navigraph token refresh failed (HTTP ${result.status}).`);
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function accessToken(force = false) {
    await load();
    client();
    if (!session) throw new NavigraphError('signed-out', 'Sign in with Navigraph to load airport layouts.');
    if (force || !session.accessToken || session.expiresAt - now() < 60000) await refresh();
    return session.accessToken;
  }

  /** One AMDB request for the listed layers; null when Navigraph has no layout for the airport. */
  async function amdb(icao, layers) {
    const url = new URL(`${amdbRoot()}/${encodeURIComponent(icao)}`);
    url.searchParams.set('include', layers.join(','));
    url.searchParams.set('projection', 'EPSG:4326');
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await accessToken(attempt > 0);
      const response = await fetcher(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(45000),
      });
      if (response.status === 401 && attempt === 0) { await response.body?.cancel(); continue; }
      if (response.status === 404) { await response.body?.cancel(); return null; }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel();
        throw new NavigraphError('no-access', 'This Navigraph account cannot load airport layouts (AMDB). Check the subscription.');
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new NavigraphError('navigraph-unavailable', `Navigraph airport layouts answered HTTP ${response.status}.`);
      }
      return response.json();
    }
    return null;
  }

  async function status() {
    await load();
    return {
      configured: Boolean(credentials),
      state: pending ? 'pending' : session ? 'signed-in' : 'signed-out',
      user: session?.user ?? null,
      subscriptions: session?.subscriptions ?? [],
      code: pending ? {
        userCode: pending.userCode, verificationUri: pending.uri, verificationUriComplete: pending.uriComplete,
        expiresAt: pending.expiresAt,
      } : null,
      error: lastError,
    };
  }

  return { status, login, cancel, logout, accessToken, amdb, onChange: listener => listeners.add(listener) };
}
