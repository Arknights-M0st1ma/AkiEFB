export const TILE = 256;
export const WAYPOINT_LABEL_ZOOM = 5;

export function project(lat, lon, zoom) {
  const latitude = Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI / 180;
  const scale = TILE * 2 ** zoom;
  const sine = Math.sin(latitude);
  return { x: (lon + 180) / 360 * scale, y: (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * scale };
}

export function unproject(x, y, zoom) {
  const scale = TILE * 2 ** zoom;
  const n = Math.PI - 2 * Math.PI * y / scale;
  return { lat: 180 / Math.PI * Math.atan(Math.sinh(n)), lon: x / scale * 360 - 180 };
}

export function wrapNear(lon, reference) {
  return lon + 360 * Math.round((reference - lon) / 360);
}
