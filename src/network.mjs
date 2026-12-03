// Transient failures must not turn a single pooled connection failure into a failed flight load.
export async function request(url, { fetcher = fetch, attempts = 3, timeoutMs = 8000, ...options } = {}) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetcher(url, {
        ...options,
        headers: { ...options.headers, Connection: 'close' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (attempt < attempts - 1 && [429, 502, 503, 504].includes(response.status)) {
        await response.body?.cancel();
        continue;
      }
      return response;
    } catch (error) {
      last = error;
      if (attempt === attempts - 1) throw error;
    }
  }
  throw last;
}
