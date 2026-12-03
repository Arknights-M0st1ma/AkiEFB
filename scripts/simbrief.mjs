import { readFile } from 'node:fs/promises';
import { fetchSimBrief, parseSimBrief } from '../src/simbrief.mjs';

const [mode, argument, ...rest] = process.argv.slice(2);
try {
  if (!argument || rest.length || !['--file', '--pilot-id', '--username'].includes(mode)) {
    throw new Error('Usage: npm run simbrief -- --file plan.json | --pilot-id YOUR_ID | --username YOUR_USERNAME');
  }
  const plan = mode === '--file'
    ? parseSimBrief(await readFile(argument, 'utf8'))
    : await fetchSimBrief(mode === '--pilot-id' ? { pilotId: argument } : { username: argument });
  process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
