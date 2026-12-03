import { strict as assert } from 'node:assert';
import test from 'node:test';
import { DEFAULT_CREW, MAX_NAME_LENGTH, cleanName, normalizeCrew, savedCrew } from '../src/crew.mjs';

test('crew names are trimmed, single-spaced and stripped of control characters', () => {
  assert.equal(cleanName('  Aki   Chen  '), 'Aki Chen');
  assert.equal(cleanName('Naruse\nShiroha​'), 'Naruse Shiroha');
  assert.equal(cleanName('日立\tまこ'), '日立 まこ');
  assert.equal(cleanName(42), '');
  assert.equal(cleanName(null), '');
});

test('crew names are limited by characters, not bytes', () => {
  const long = '😀'.repeat(MAX_NAME_LENGTH + 5);
  assert.equal([...cleanName(long)].length, MAX_NAME_LENGTH);
  assert.equal(cleanName('a'.repeat(31) + ' b'), 'a'.repeat(31), 'a trailing space left by the cut is trimmed');
});

test('a saved crew keeps only the three seats and allows empty seats', () => {
  assert.deepEqual(normalizeCrew({ captain: ' Ken ', firstOfficer: '', extra: 'x' }), { captain: 'Ken', firstOfficer: '', relief: '' });
  assert.throws(() => normalizeCrew(null), /Invalid crew/u);
  assert.throws(() => normalizeCrew(['Ken']), /Invalid crew/u);
});

test('the Crew card uses the defaults until names are saved', () => {
  assert.deepEqual(savedCrew({}), { crew: DEFAULT_CREW, custom: false });
  assert.deepEqual(savedCrew({ crew: undefined }), { crew: DEFAULT_CREW, custom: false });
  assert.deepEqual(savedCrew({ crew: { captain: 'Ken', firstOfficer: 'Ann', relief: '' } }),
    { crew: { captain: 'Ken', firstOfficer: 'Ann', relief: '' }, custom: true });
  assert.deepEqual(savedCrew({ crew: { captain: 7 } }).crew, { captain: '', firstOfficer: '', relief: '' });
});
