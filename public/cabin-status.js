const flightStatus = { ready: 'Ready', started: 'Flight started', complete: 'Flight complete' };

export function cabinSettings(cabin) {
  const pack = cabin.pack || 'None';
  const mode = cabin.auto === false ? 'Manual' : 'Automatic';
  const status = cabin.current ? `Playing · ${cabin.current}` : flightStatus[cabin.flight] || 'Idle';
  return { pack, mode, status };
}
