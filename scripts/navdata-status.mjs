import { cycleFromDate } from '../src/navdata-cycle.mjs';
import { navdataStatus, verifyDatabase } from '../src/navdata-status.mjs';

const usage = 'Usage: node scripts/navdata-status.mjs status [--path <file>] | latest | verify --file <file>';
const [command, ...args] = process.argv.slice(2);

function option(name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

const print = value => process.stdout.write(`${JSON.stringify(value)}\n`);

try {
  if (command === 'status') print(navdataStatus({ path: option('--path') }));
  else if (command === 'latest') print(cycleFromDate(new Date()));
  else if (command === 'verify' && option('--file')) print(verifyDatabase(option('--file')));
  else throw new Error(usage);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
