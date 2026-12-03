// Decides what the GitHub Actions release workflow does for one run.
//
//   publish  build, upload to a draft release, verify, then publish as latest
//   dry-run  build and check everything, publish nothing (pull requests, manual test runs)
//   skip     nothing to do (this version is already released)
//
// CLI (used by .github/workflows/release.yml), prints GitHub step outputs:
//   node tools/release/release-plan.mjs --event push --ref refs/heads/main --version 0.5.0 \
//     --latest v0.4.0 --release '{"isDraft":true}' --tag-exists false --dry-run false
import { pathToFileURL } from 'node:url';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/u;
const MAIN = 'refs/heads/main';

export function compareVersions(a, b) {
  const x = SEMVER.exec(a), y = SEMVER.exec(b);
  if (!x || !y) throw new Error(`Cannot compare versions ${a} and ${b}`);
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) - Number(y[i]);
  return 0;
}

export function planRelease({ event, ref, version, latestTag = '', release = null, tagExists = false, dryRun = false }) {
  if (!SEMVER.test(version ?? '')) throw new Error(`package.json version must be X.Y.Z, got "${version}"`);
  const tag = `v${version}`;
  const latest = latestTag ? latestTag.replace(/^v/u, '') : '';
  if (latest && !SEMVER.test(latest)) throw new Error(`Latest release tag ${latestTag} is not vX.Y.Z`);
  const base = { tag, version, latestTag: latestTag || '', replaceDraft: false };
  if (event === 'pull_request' || dryRun) return { ...base, action: 'dry-run', reason: 'Build and verify only; nothing is published.' };
  if (ref !== MAIN) throw new Error(`Releases are published from main only (this run is on ${ref}). Use dry_run to test a branch.`);
  if (release && !release.isDraft) return { ...base, action: 'skip', reason: `${tag} is already released.` };
  if (!release && tagExists) throw new Error(`Tag ${tag} exists without a release. Delete the tag or bump package.json.`);
  if (latest && compareVersions(version, latest) <= 0) {
    throw new Error(`package.json ${version} is not newer than the latest release ${latestTag}; the updater never downgrades.`);
  }
  return { ...base, action: 'publish', replaceDraft: Boolean(release?.isDraft),
    reason: release?.isDraft ? `Replacing the unfinished draft ${tag}.` : `Publishing ${tag}.` };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--')) throw new Error(`Unexpected argument ${argv[i]}`);
    args[argv[i].slice(2)] = argv[i + 1] ?? '';
  }
  return args;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = parseArgs(process.argv.slice(2));
  const release = args.release && args.release !== 'null' ? JSON.parse(args.release) : null;
  const plan = planRelease({
    event: args.event, ref: args.ref, version: args.version, latestTag: args.latest, release,
    tagExists: args['tag-exists'] === 'true', dryRun: args['dry-run'] === 'true',
  });
  console.error(`release plan: ${plan.action} ${plan.tag} - ${plan.reason}`);
  for (const [key, value] of Object.entries({ action: plan.action, tag: plan.tag, version: plan.version,
    latest: plan.latestTag, replace_draft: String(plan.replaceDraft), reason: plan.reason })) {
    console.log(`${key}=${value}`);
  }
}
