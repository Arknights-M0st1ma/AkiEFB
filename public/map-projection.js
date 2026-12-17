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

// Follow stores the aircraft's offset as fractions of the viewport, independent of
// range, latitude and device rotation. A pan does not change the zoom policy.
export function createFollowCamera(onFollow) {
  let active = false, manualZoom = false, x = 0, y = 0;
  let startAircraft, startZoom;
  const adjusted = () => Boolean(x || y || manualZoom);
  function set(next) {
    if (active === next && !adjusted()) return;
    active = next;
    x = y = 0;
    manualZoom = false;
    onFollow?.(active, false);
  }
  return {
    set,
    get active() { return active; },
    get autoZoom() { return active && !manualZoom; },
    lockZoom() {
      if (!active || manualZoom) return;
      manualZoom = true;
      onFollow?.(true, true);
    },
    start(view, aircraft) {
      startAircraft = aircraft;
      startZoom = view.zoom;
    },
    settle(view, width, height) {
      if (!active || !startAircraft || !width || !height) return;
      const center = project(view.lat, view.lon, view.zoom);
      const plane = project(startAircraft.lat, wrapNear(startAircraft.lon, view.lon), view.zoom);
      const dx = plane.x - center.x, dy = plane.y - center.y;
      if (Math.abs(dx) > width / 2 || Math.abs(dy) > height / 2) return set(false);
      x = Math.abs(dx) < .5 ? 0 : dx / width;
      y = Math.abs(dy) < .5 ? 0 : dy / height;
      manualZoom ||= Math.abs(view.zoom - startZoom) > .001;
      onFollow?.(true, adjusted());
    },
    center(view, aircraft, width, height) {
      if (!active || !aircraft) return view;
      const lon = wrapNear(aircraft.lon, view.lon);
      if (!x && !y) return { ...view, lat: Math.max(-85, Math.min(85, aircraft.lat)), lon };
      const plane = project(aircraft.lat, lon, view.zoom);
      const center = unproject(plane.x - x * width, plane.y - y * height, view.zoom);
      return { ...center, zoom: view.zoom };
    },
  };
}
