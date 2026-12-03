import https from 'node:https';

// A private agent bypasses Node's global proxy-from-environment configuration.
const agent = new https.Agent({ keepAlive: true, proxyEnv: {} });
export function weatherFetch(url, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { agent, signal, headers: { Accept: 'application/json' } }, response => {
      const chunks = [];
      let length = 0;
      response.on('data', chunk => {
        length += chunk.length;
        if (length > 5_000_000) { request.destroy(new Error('Weather response too large')); return; }
        chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve({
          ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode,
          json: async () => JSON.parse(body), text: async () => body,
        });
      });
    });
    request.on('error', reject);
  });
}
