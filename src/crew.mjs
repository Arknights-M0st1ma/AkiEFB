// Crew names shown on the DASH Crew card. They are saved on the PC so every device shows the same crew.

export const CREW_SEATS = ['captain', 'firstOfficer', 'relief'];
export const DEFAULT_CREW = Object.freeze({ captain: 'Aki Chen', firstOfficer: 'Naruse Shiroha', relief: 'Hitachi Mako' });
export const MAX_NAME_LENGTH = 32;

/** Trims, collapses spaces and drops control characters. An empty string means the seat is not shown. */
export function cleanName(value) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim();
  return [...text].slice(0, MAX_NAME_LENGTH).join('').trim();
}

/** Accepts a crew object from the iPad; unknown keys are ignored. */
export function normalizeCrew(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid crew names');
  return Object.fromEntries(CREW_SEATS.map(seat => [seat, cleanName(input[seat])]));
}

/** The saved crew, or the defaults when nothing valid has been saved. */
export function savedCrew(settings) {
  const saved = settings?.crew;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return { crew: { ...DEFAULT_CREW }, custom: false };
  return { crew: Object.fromEntries(CREW_SEATS.map(seat => [seat, cleanName(saved[seat])])), custom: true };
}
