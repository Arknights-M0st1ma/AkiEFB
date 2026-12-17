import test from 'node:test';
import assert from 'node:assert/strict';
import { japanPressure } from '../public/weather-pressure.js';

test('DEP and ARR convert explicit Japanese QNH independently, including Okinawa', () => {
  assert.equal(japanPressure('RJTT', 'METAR RJTT 170000Z 9999 Q1013='), 'QNH 1013 hPa ≈ 29.91 inHg');
  assert.equal(japanPressure('roah', 'SPECI ROAH 170015Z Q0990 RMK 1CU'), 'QNH 990 hPa ≈ 29.23 inHg');
  assert.equal(japanPressure('RJAA', 'TAF AMD RJAA 170500Z 1706/1806 Q1020'), 'QNH 1020 hPa ≈ 30.12 inHg');
  assert.equal(japanPressure('RJTT', 'TAF RJTT 170500Z 1706/1806 9999 SCT030'), '');
});

test('no inferred, foreign, malformed, inHg, remarks or stale station pressure', () => {
  for (const value of [null, '', 'A2992', 'Q////', 'Q0000', 'Q1234', 'Q100', 'Q10000', 'Q1013AA',
    'RJTT 9999 RMK Q1010', 'METAR COR ZSPD 170000Z Q1011', 'ROAH 170000Z Q1022', 'R07/Q1020']) {
    assert.equal(japanPressure('RJTT', value), '');
  }
  for (const station of ['ZSPD', 'RKSI', 'VHHH', null, 'RJ']) assert.equal(japanPressure(station, 'Q1013'), '');
});
