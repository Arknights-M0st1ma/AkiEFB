// VHF COM1 frequency validation and simulator encoding helpers (MSFS 2024 Hz / BCD16, X-Plane 12 8.33 kHz).

export const COM_MIN_KHZ = 118_000;
export const COM_MAX_KHZ = 136_990;

/**
 * Parse and validate an aviation VHF COM frequency (118.000–136.990 MHz, 25 kHz or 8.33 kHz channel).
 * Returns normalized encodings for MSFS 2024 SimConnect and X-Plane 12 DataRefs.
 */
export function parseComFrequency(input) {
  if (input == null || input === '') {
    throw new Error('Frequency is required.');
  }
  const raw = typeof input === 'number' ? String(input) : String(input).trim();
  if (!/^\d{3}(?:\.\d{1,3})?$/u.test(raw)) {
    throw new Error(`Invalid COM frequency: ${raw}`);
  }
  const mhz = Number(raw);
  if (!Number.isFinite(mhz)) {
    throw new Error(`Invalid COM frequency: ${raw}`);
  }
  const khz = Math.round(mhz * 1000);
  if (khz < COM_MIN_KHZ || khz > COM_MAX_KHZ) {
    throw new Error(`COM frequency out of VHF range (118.000–136.990 MHz): ${raw}`);
  }
  // Every valid 25 kHz and 8.33 kHz ICAO channel name is a multiple of 5 kHz.
  if (khz % 5 !== 0) {
    throw new Error(`Unsupported COM channel spacing: ${raw}`);
  }
  const formatted = (khz / 1000).toFixed(3);
  const hz = khz * 1000;
  const xp10khz = Math.floor(khz / 10);
  // Legacy SimConnect COM_STBY_RADIO_SET BCD16 drops the leading "1" (e.g. 132.45 -> 0x3245).
  const bcdDigits = xp10khz % 10000;
  const d3 = Math.floor(bcdDigits / 1000) % 10;
  const d2 = Math.floor(bcdDigits / 100) % 10;
  const d1 = Math.floor(bcdDigits / 10) % 10;
  const d0 = bcdDigits % 10;
  const bcd16 = (d3 << 12) | (d2 << 8) | (d1 << 4) | d0;

  return {
    mhz: khz / 1000,
    formatted,
    khz,
    hz,
    xp10khz,
    bcd16,
  };
}

export function isValidComFrequency(input) {
  try {
    parseComFrequency(input);
    return true;
  } catch {
    return false;
  }
}
