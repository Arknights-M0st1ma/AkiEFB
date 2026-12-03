import * as http from 'node:http';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createGitHubAccess } from '../src/github-access.mjs';

http.setGlobalProxyFromEnv?.();
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
try {
  if (process.argv[2] === '--resume') {
    const auth = createGitHubAccess();
    const result = await auth.resume(JSON.parse(readFileSync(0, 'utf8')));
    send({ ...result, session: auth.launcherSession() });
    process.exitCode = result.state === 'authorized' ? 0 : 1;
  } else {
    const auth = createGitHubAccess();
    let status = await auth.start();
    if (status.state === 'pending') send(status);
    let retrying = false;
    while (status.state === 'pending') {
      await sleep(Math.max(250, status.retryAfterMs));
      status = await auth.poll();
      if (status.state === 'pending' && Boolean(status.reason) !== retrying) {
        retrying = Boolean(status.reason);
        send(status);
      }
    }
    send({ ...status, session: auth.launcherSession() });
    process.exitCode = status.state === 'authorized' ? 0 : 1;
  }
} catch {
  send({ state: 'unavailable' });
  process.exitCode = 1;
}
