const loginRoot = 'https://github.com/login';
const apiRoot = 'https://api.github.com';
const clientId = 'Iv23li6w6ra0aXlDLaVz';
export const manualRepository = 'JapanCoastGuard114514/AkiEFB-manuals';
const accessCheckInterval = 30_000;

class GitHubRequestError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function connectionError(error) {
  if (error instanceof GitHubRequestError) return error;
  const code = error.cause?.code ?? error.code;
  if (error.name === 'TimeoutError' || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)) {
    return new GitHubRequestError('timeout');
  }
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return new GitHubRequestError('dns');
  if (/CERT|TLS|SSL|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/u.test(code ?? '')) return new GitHubRequestError('tls');
  return new GitHubRequestError('network');
}

export function isLocalAccessRequest(req) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
    && /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/iu.test(req.headers.host ?? '')
    && req.headers['sec-fetch-site'] !== 'cross-site';
}

export function createGitHubAccess({ fetcher = fetch, now = Date.now, initialSession } = {}) {
  let pending, operation;
  let session = initialSession && { ...initialSession };
  let state = 'signed-out';
  let generation = 0;

  async function request(url, options, retry = false) {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetcher(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(12_000) });
        if (response.status >= 500) {
          await response.body?.cancel();
          throw new GitHubRequestError('service');
        }
        return response;
      } catch (error) {
        const failure = connectionError(error);
        if (!retry || attempt || failure.code === 'tls') throw failure;
      }
    }
  }

  async function github(path, parameters, retry = false) {
    const response = await request(loginRoot + path, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams({ client_id: clientId, ...parameters }),
    }, retry);
    let data;
    try { data = await response.json(); }
    catch { throw new GitHubRequestError('unexpected-response'); }
    if (!response.ok && !data?.error) throw new GitHubRequestError(response.status === 429 ? 'rate-limit' : 'unexpected-response');
    return data ?? {};
  }

  function snapshot() {
    if (session?.expiresAt <= now()) logout('expired');
    if (pending?.expiresAt <= now()) logout('expired');
    if (pending) {
      return {
        state: 'pending', userCode: pending.userCode, verificationUrl: 'https://github.com/login/device',
        retryAfterMs: Math.max(0, pending.nextPoll - now()),
      };
    }
    return session ? { state, login: session.login } : { state };
  }

  function logout(nextState = 'signed-out') {
    generation += 1;
    pending = session = null;
    state = nextState;
    return { state };
  }

  function run(action) {
    operation ??= action(generation).finally(() => { operation = null; });
    return operation;
  }

  function start() {
    const status = snapshot();
    if (pending || session) return Promise.resolve(status);
    return run(async version => {
      let data;
      try { data = await github('/device/code', undefined, true); }
      catch (error) {
        if (version !== generation) return snapshot();
        return { ...logout('unavailable'), reason: connectionError(error).code };
      }
      if (version !== generation) return snapshot();
      if (!data.device_code || !/^[A-Z0-9-]{4,16}$/iu.test(data.user_code ?? '') || !(data.expires_in > 0)) {
        state = data.error === 'device_flow_disabled' ? 'device-flow-disabled'
          : ['incorrect_client_credentials', 'invalid_client', 'not_found'].includes(data.error) ? 'invalid-client' : 'unavailable';
        return snapshot();
      }
      const interval = Math.max(5, Number(data.interval) || 5) * 1000;
      pending = {
        deviceCode: data.device_code, userCode: data.user_code, interval,
        expiresAt: now() + data.expires_in * 1000, nextPoll: now() + interval,
      };
      return snapshot();
    });
  }

  async function api(path, token) {
    return request(apiRoot + path, {
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'AkiEFB' },
    }, true);
  }

  function makeSession(data, login) {
    if (!/^ghu_[A-Za-z0-9]+$/u.test(data.access_token ?? '')) return null;
    const result = { login, token: data.access_token, expiresAt: now() + (Number(data.expires_in) || 28800) * 1000 };
    if (/^ghr_[A-Za-z0-9]+$/u.test(data.refresh_token ?? '') && Number(data.refresh_token_expires_in) > 0) {
      result.refreshToken = data.refresh_token;
      result.refreshExpiresAt = now() + Number(data.refresh_token_expires_in) * 1000;
    }
    return result;
  }

  async function checkAccess() {
    snapshot();
    const current = session;
    if (!current) return { status: 401, code: 'sign-in' };
    if (current.checkedUntil > now()) return current.access;
    current.check ??= (async () => {
      try {
        const response = await api(`/repos/${manualRepository}`, current.token);
        if (session !== current || snapshot().state === 'expired') return { status: 401, code: 'sign-in' };
        if (response.status === 401) {
          logout('expired');
          return { status: 401, code: 'sign-in' };
        }
        let allowed = false;
        if (response.ok) {
          const repo = await response.json();
          allowed = repo.private === true && repo.full_name?.toLowerCase() === manualRepository.toLowerCase()
            && repo.permissions?.pull !== false;
        } else if (response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after')) {
          throw new GitHubRequestError('rate-limit');
        } else if (![403, 404].includes(response.status)) {
          throw new GitHubRequestError('unexpected-response');
        }
        if (session !== current || snapshot().state === 'expired') return { status: 401, code: 'sign-in' };
        state = allowed ? 'authorized' : 'forbidden';
        current.access = allowed ? { status: 200 } : { status: 403, code: 'repository-access' };
        current.checkedUntil = now() + accessCheckInterval;
        return current.access;
      } catch (error) {
        if (session !== current) return { status: 401, code: 'sign-in' };
        state = 'unavailable';
        return { status: 503, code: 'github-unavailable', reason: connectionError(error).code };
      }
    })().finally(() => { current.check = null; });
    return current.check;
  }

  function poll() {
    const status = snapshot();
    if (!pending || pending.nextPoll > now()) return Promise.resolve(status);
    return run(async version => {
      const attempt = pending;
      attempt.nextPoll = now() + attempt.interval;
      let data;
      try {
        data = await github('/oauth/access_token', {
          device_code: attempt.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        });
      } catch (error) {
        if (version !== generation || pending !== attempt) return snapshot();
        const { code } = connectionError(error);
        if (['tls', 'unexpected-response'].includes(code)) return { ...logout('unavailable'), reason: code };
        attempt.nextPoll = now() + attempt.interval;
        return { ...snapshot(), reason: code };
      }
      if (version !== generation || pending !== attempt) return snapshot();
      if (data.error === 'authorization_pending') return snapshot();
      if (data.error === 'slow_down') {
        attempt.interval = Math.max(attempt.interval + 5000, (Number(data.interval) || 0) * 1000);
        attempt.nextPoll = now() + attempt.interval;
        return snapshot();
      }
      if (!data.access_token) {
        return logout(data.error === 'access_denied' ? 'denied'
          : ['expired_token', 'token_expired'].includes(data.error) ? 'expired' : 'unavailable');
      }
      let login;
      try {
        const profile = await api('/user', data.access_token);
        if (!profile.ok) throw new Error('GitHub profile lookup failed.');
        ({ login } = await profile.json());
      } catch (error) {
        if (version !== generation) return snapshot();
        return { ...logout('unavailable'), reason: connectionError(error).code };
      }
      if (version !== generation || pending !== attempt) return snapshot();
      if (typeof login !== 'string' || !login) return logout('unavailable');
      pending = null;
      session = makeSession(data, login);
      if (!session) return logout('unavailable');
      const access = await checkAccess();
      return { ...snapshot(), ...(access.reason ? { reason: access.reason } : {}) };
    });
  }

  async function resume(saved) {
    if (typeof saved?.login !== 'string' || !saved.login || !/^ghu_[A-Za-z0-9]+$/u.test(saved.token ?? '')
      || !Number.isFinite(saved.expiresAt)) return logout('expired');
    if (saved.expiresAt > now()) {
      session = { ...saved };
      const access = await checkAccess();
      if (access.status !== 401) return { ...snapshot(), reason: access.reason };
    }
    if (!/^ghr_[A-Za-z0-9]+$/u.test(saved.refreshToken ?? '') || !(saved.refreshExpiresAt > now())) {
      return logout('expired');
    }
    let data;
    try {
      // GitHub rotates refresh tokens. A timed-out exchange must not be retried blindly.
      data = await github('/oauth/access_token', {
        grant_type: 'refresh_token', refresh_token: saved.refreshToken,
      });
    } catch (error) {
      return { ...logout('unavailable'), reason: connectionError(error).code };
    }
    if (['bad_refresh_token', 'invalid_grant', 'expired_token', 'token_expired'].includes(data.error)) {
      return logout('expired');
    }
    session = makeSession(data, saved.login);
    if (!session) return logout('unavailable');
    const renewed = { ...session };
    const access = await checkAccess();
    return { ...snapshot(), reason: access.reason, ...(access.status === 503 ? { renewed } : {}) };
  }

  return {
    start, poll, resume, snapshot, logout: () => logout(), checkAccess,
    launcherSession: () => state === 'authorized'
      ? { login: session.login, token: session.token, expiresAt: session.expiresAt,
          refreshToken: session.refreshToken, refreshExpiresAt: session.refreshExpiresAt } : null,
  };
}
