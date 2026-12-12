import test from 'node:test';
import assert from 'node:assert/strict';
import { airportTimeZone } from '../src/airport-timezones.mjs';
import { formatLocalTime, zoneOffset } from '../public/local-time.js';

const unix = iso => Date.parse(iso) / 1000;

test('resolves the airport location, not the computer timezone', () => {
  assert.equal(airportTimeZone('rjtt'), 'Asia/Tokyo');
  assert.equal(airportTimeZone('KLAX'), 'America/Los_Angeles');
  assert.equal(airportTimeZone('ZZZZ'), null);
  assert.equal(formatLocalTime(unix('2026-11-03T04:35:00Z'), airportTimeZone('RJTT')), '1335L');
  assert.equal(formatLocalTime(unix('2026-11-03T14:25:00Z'), airportTimeZone('KLAX')), '0625L');
});
test('applies summer and winter DST rules for the event date', () => {
  assert.equal(formatLocalTime(unix('2026-01-03T14:25:00Z'), 'America/Los_Angeles'), '0625L');
  assert.equal(formatLocalTime(unix('2026-07-03T14:25:00Z'), 'America/Los_Angeles'), '0725L');
  assert.equal(formatLocalTime(unix('2026-07-03T14:25:00Z'), 'Europe/London'), '1525L');
});
test('LOG reuses formatters while each event keeps its own time and UTC offset across DST', t => {
  const formatter = t.mock.method(Intl, 'DateTimeFormat');
  const zone = 'America/New_York';
  const before = unix('2026-03-08T06:59:00Z');
  const after = unix('2026-03-08T07:00:00Z');
  for (let refresh = 0; refresh < 3; refresh++) {
    assert.equal(formatLocalTime(before, zone), '0159L');
    assert.equal(formatLocalTime(after, zone), '0300L');
    assert.deepEqual(zoneOffset(before, zone), { minutes: -300, label: '-0500' });
    assert.deepEqual(zoneOffset(after, zone), { minutes: -240, label: '-0400' });
  }
  assert.equal(formatter.mock.callCount(), 2);
});
test('handles fractional-hour offsets, midnight and a UTC date crossing', () => {
  assert.equal(formatLocalTime(unix('2026-01-01T23:00:00Z'), 'Asia/Kathmandu'), '0445L');
  assert.equal(formatLocalTime(unix('2026-01-01T15:00:00Z'), 'Asia/Tokyo'), '0000L');
  assert.equal(formatLocalTime(0, 'UTC'), '0000L');
});
test('leaves unknown or invalid timezones empty instead of using host local time', () => {
  assert.equal(formatLocalTime(null, 'UTC'), '—');
  assert.equal(formatLocalTime(1, null), '—');
  assert.equal(formatLocalTime(1, 'Invalid/Zone'), '—');
});
