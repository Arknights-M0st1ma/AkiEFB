import { manualRepository } from './github-access.mjs';

const apiRoot = `https://api.github.com/repos/${manualRepository}/releases`;
const storageHosts = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com']);

export function createGitHubRelease(token, fetcher) {
  function headers(accept) {
    const bearer = token();
    if (!bearer) throw new Error('GitHub login is required.');
    return { Accept: accept, Authorization: `Bearer ${bearer}`, 'User-Agent': 'AkiEFB' };
  }

  function release(tag) {
    return fetcher(`${apiRoot}/tags/${encodeURIComponent(tag)}`, {
      headers: headers('application/vnd.github+json'), redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
  }

  async function asset(id, range, signal) {
    const downloadHeaders = { 'Accept-Encoding': 'identity' };
    if (range) downloadHeaders.Range = `bytes=${range.start}-${range.end}`;
    const url = `${apiRoot}/assets/${id}`;
    const response = await fetcher(url, {
      headers: { ...headers('application/octet-stream'), ...downloadHeaders }, redirect: 'manual', signal,
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = new URL(response.headers.get('location') ?? '', url);
    if (location.protocol !== 'https:' || location.username || location.password || location.port || !storageHosts.has(location.hostname)) {
      throw new Error('Unexpected GitHub asset redirect.');
    }
    // Preserve Range and keep the GitHub token on the API host.
    return fetcher(location.href, { headers: downloadHeaders, redirect: 'error', signal });
  }

  return { release, asset };
}
