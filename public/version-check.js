// Frontend version mismatch detector for iPad / background browser tabs & PWAs.
// Captures the running AkiEFB version at boot and signals when the PC Bridge restarts on a new version.

export function normalizeVersion(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.replace(/^v/iu, '') : null;
}

export function formatVersionUpdateMessage(serverVersion) {
  const clean = normalizeVersion(serverVersion) || 'new version';
  const label = clean === 'new version' ? clean : `v${clean}`;
  return `AkiEFB updated to ${label} — Reload now to use the latest version`;
}

export function buildCacheBustReloadUrl(href, version, nowMs = Date.now()) {
  const url = new URL(href);
  const tag = `${normalizeVersion(version) || 'reload'}-${Math.floor(nowMs)}`;
  url.searchParams.set('_akiefb_v', tag);
  return url.toString();
}

export async function performCacheBypassReload({
  version,
  locationObj = globalThis.location,
  cachesObj = globalThis.caches,
  nowMs = Date.now(),
} = {}) {
  try {
    if (cachesObj && typeof cachesObj.keys === 'function') {
      const keys = await cachesObj.keys();
      await Promise.all(keys.map(key => cachesObj.delete(key)));
    }
  } catch { /* Best-effort cache cleanup before hard reload. */ }
  if (!locationObj?.href) return null;
  const nextUrl = buildCacheBustReloadUrl(locationObj.href, version, nowMs);
  if (typeof locationObj.replace === 'function') locationObj.replace(nextUrl);
  else if (typeof locationObj.reload === 'function') locationObj.reload();
  return nextUrl;
}

export function createVersionMonitor({ initialVersion = null, initialBootId = null } = {}) {
  let clientVersion = normalizeVersion(initialVersion);
  let clientBootId = typeof initialBootId === 'string' && initialBootId.trim() ? initialBootId.trim() : null;
  let serverVersion = clientVersion;
  let serverBootId = clientBootId;
  let dismissedVersion = null;

  function state() {
    const updateAvailable = Boolean(clientVersion && serverVersion && serverVersion !== clientVersion);
    const shouldPrompt = updateAvailable && dismissedVersion !== serverVersion;
    return {
      clientVersion,
      clientBootId,
      serverVersion,
      serverBootId,
      updateAvailable,
      shouldPrompt,
    };
  }

  function observe({ version, bootId } = {}) {
    const clean = normalizeVersion(version);
    const cleanBoot = typeof bootId === 'string' && bootId.trim() ? bootId.trim() : null;
    if (!clean) return state();
    if (!clientVersion) {
      clientVersion = clean;
      clientBootId = cleanBoot;
    }
    serverVersion = clean;
    if (cleanBoot) serverBootId = cleanBoot;
    return state();
  }

  function dismiss() {
    if (serverVersion && serverVersion !== clientVersion) {
      dismissedVersion = serverVersion;
    }
    return state();
  }

  return { observe, dismiss, state };
}
