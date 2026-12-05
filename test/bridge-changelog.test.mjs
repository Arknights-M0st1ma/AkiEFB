import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The About tab prints an embedded list, so the list is pinned to the release it ships
// with: a version bump without matching notes fails here instead of shipping a page that
// never mentions the build it belongs to.
const repo = new URL('../', import.meta.url);
const read = path => readFileSync(fileURLToPath(new URL(path, repo)), 'utf8');

const changelog = read('tools/bridge/Changelog.cs');
const bridge = read('tools/bridge/AkiEFBBridge.cs');
const service = read('scripts/server.mjs');
const version = JSON.parse(read('package.json')).version;

const notes = changelog
  .split('new ReleaseNote(')
  .slice(1)
  .map(block => {
    const strings = [...block.split('}),')[0].matchAll(/"([^"]*)"/gu)].map(match => match[1]);
    return { version: strings[0], date: strings[1], lines: strings.slice(2) };
  });

const semver = value => value.split('.').map(Number);

test('the About tab lists five complete releases', () => {
  assert.equal(notes.length, 5);
  for (const note of notes) {
    assert.match(note.version, /^\d+\.\d+\.\d+$/u);
    assert.match(note.date, /^\d{1,2} [A-Z][a-z]{2} \d{4}$/u);
    assert.ok(note.lines.length >= 2, `v${note.version} needs at least two notes`);
    for (const line of note.lines) {
      assert.ok(line.length >= 12, `v${note.version} has a stub note: ${line}`);
      assert.ok(line.length <= 70, `v${note.version} note wraps too far: ${line}`);
    }
  }
});

test('the About tab starts with the version this build reports', () => {
  assert.equal(notes[0].version, version);
});

test('release notes run newest first', () => {
  for (let index = 1; index < notes.length; index += 1) {
    const [aMajor, aMinor, aPatch] = semver(notes[index - 1].version);
    const [bMajor, bMinor, bPatch] = semver(notes[index].version);
    const older = bMajor - aMajor || bMinor - aMinor || bPatch - aPatch;
    assert.ok(older < 0, `${notes[index - 1].version} must be newer than ${notes[index].version}`);
  }
});

test('the launcher posts the account keys the service validates', () => {
  const request = bridge.split('\n').find(line => line.includes('string body =') && line.includes('simbriefPilotId'));
  assert.ok(request, 'the launcher no longer builds a settings request');
  assert.ok(request.includes('hoppieAcarsId'), 'the request must carry Hoppie ACARS ID');
  assert.ok(request.includes('vatsimCid'), 'the request must carry VATSIM CID');
  for (const key of ['simbriefPilotId', 'hoppieAcarsId', 'vatsimCid']) {
    assert.ok(service.includes(`'${key}'`), `the service no longer accepts ${key}`);
  }
});
