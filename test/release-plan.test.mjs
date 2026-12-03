import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compareVersions, planRelease } from '../tools/release/release-plan.mjs';

const main = { event: 'push', ref: 'refs/heads/main' };

test('versions compare numerically, not as text', () => {
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0);
  assert.equal(compareVersions('1.2.3', '1.2.3'), 0);
  assert.ok(compareVersions('0.4.0', '0.4.1') < 0);
  assert.throws(() => compareVersions('0.4', '0.4.0'));
});

test('a version bump on main publishes, a repeat run skips, an unfinished draft is replaced', () => {
  assert.equal(planRelease({ ...main, version: '0.5.0', latestTag: 'v0.4.0' }).action, 'publish');
  assert.equal(planRelease({ ...main, version: '0.1.0' }).action, 'publish', 'first release ever');
  const done = planRelease({ ...main, version: '0.4.0', latestTag: 'v0.4.0', release: { isDraft: false }, tagExists: true });
  assert.equal(done.action, 'skip');
  const draft = planRelease({ ...main, version: '0.5.0', latestTag: 'v0.4.0', release: { isDraft: true } });
  assert.deepEqual([draft.action, draft.replaceDraft], ['publish', true]);
});

test('pull requests and manual dry runs never publish, even on main', () => {
  assert.equal(planRelease({ event: 'pull_request', ref: 'refs/pull/7/merge', version: '0.4.0', latestTag: 'v0.4.0',
    release: { isDraft: false } }).action, 'dry-run');
  assert.equal(planRelease({ event: 'workflow_dispatch', ref: 'refs/heads/main', version: '0.5.0', dryRun: true }).action, 'dry-run');
});

test('mistakes stop the release instead of publishing something the updater would reject', () => {
  assert.throws(() => planRelease({ ...main, version: '0.3.9', latestTag: 'v0.4.0' }), /not newer/u);
  assert.throws(() => planRelease({ ...main, version: '0.5.0', latestTag: 'v0.4.0', tagExists: true }), /without a release/u);
  assert.throws(() => planRelease({ event: 'workflow_dispatch', ref: 'refs/heads/feature', version: '0.5.0' }), /from main only/u);
  assert.throws(() => planRelease({ ...main, version: '0.5' }), /X\.Y\.Z/u);
});

test('the CLI prints step outputs for the workflow', () => {
  const script = fileURLToPath(new URL('../tools/release/release-plan.mjs', import.meta.url));
  const out = execFileSync(process.execPath, [script, '--event', 'push', '--ref', 'refs/heads/main', '--version', '0.5.0',
    '--latest', 'v0.4.0', '--release', '{"isDraft":true}', '--tag-exists', 'false', '--dry-run', 'false'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  assert.deepEqual(out.trim().split('\n'), ['action=publish', 'tag=v0.5.0', 'version=0.5.0', 'latest=v0.4.0',
    'replace_draft=true', 'reason=Replacing the unfinished draft v0.5.0.']);
});
