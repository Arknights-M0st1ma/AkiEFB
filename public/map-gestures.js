import { mapRotation, project, unproject } from '/map-projection.js';

export function bindMapGestures(box, { getView, getBearing, drawView, settled, onStart, onTap, minZoom, maxZoom }) {
  const scene = box.querySelector('.map-scene');
  const pointers = new Map();
  let preview, rect, frame, wheelTimer, lastDraw, tapCandidate;

  function draw() {
    scene.style.transform = '';
    drawView(preview);
    lastDraw = performance.now();
  }

  function finish() {
    clearTimeout(wheelTimer);
    cancelAnimationFrame(frame);
    frame = null;
    if (!preview) return;
    const finalView = preview;
    preview = null;
    scene.style.transform = '';
    scene.classList.remove('is-moving');
    drawView(finalView);
    settled?.();
  }

  function paint(now) {
    frame = null;
    const current = getView();
    const scale = 2 ** (preview.zoom - current.zoom);
    const from = project(current.lat, current.lon, current.zoom);
    const to = project(preview.lat, preview.lon, preview.zoom);
    const [dx, dy] = mapRotation(getBearing?.()).toScreen(from.x * scale - to.x, from.y * scale - to.y);
    const x = dx + rect.width / 2 * (1 - scale);
    const y = dy + rect.height / 2 * (1 - scale);
    // Refresh the scene occasionally when the preview exposes a large new area.
    if (now - lastDraw > 150 && (Math.abs(x) > rect.width * .15 ||
        Math.abs(y) > rect.height * .15 || scale < .85 || scale > 1.5)) {
      draw();
    } else {
      scene.style.transform = `translate3d(${x}px,${y}px,0) scale(${scale})`;
    }
  }

  function move(from, to, zoomDelta) {
    const view = preview ?? getView();
    const zoom = Math.min(maxZoom, Math.max(minZoom, view.zoom + zoomDelta));
    if (zoom === view.zoom && from.x === to.x && from.y === to.y) return;
    if (!preview) {
      lastDraw = performance.now();
      scene.classList.add('is-moving');
      onStart?.();
    }
    const center = project(view.lat, view.lon, view.zoom);
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const scale = 2 ** (zoom - view.zoom);
    const [dx, dy] = mapRotation(getBearing?.()).fromScreen(
      (from.x - x) * scale - (to.x - x), (from.y - y) * scale - (to.y - y));
    const next = unproject(center.x * scale + dx, center.y * scale + dy, zoom);
    preview = { ...next, lat: Math.max(-85, Math.min(85, next.lat)), zoom };
    frame ??= requestAnimationFrame(paint);
  }

  const point = event => ({ x: event.clientX, y: event.clientY });
  function anchor() {
    const [first, second] = pointers.values();
    if (!second) return { ...first, span: 1 };
    return {
      x: (first.x + second.x) / 2, y: (first.y + second.y) / 2,
      span: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
    };
  }

  box.addEventListener('pointerdown', event => {
    if (!getView() || event.button !== 0 || event.target.closest('button, a') || pointers.size >= 2) return;
    if (!pointers.size) {
      finish();
      rect = box.getBoundingClientRect();
      tapCandidate = { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now() };
    } else {
      tapCandidate = null;
    }
    pointers.set(event.pointerId, point(event));
  });
  box.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return;
    const before = anchor();
    const next = point(event);
    if (!preview && pointers.size === 1 && Math.hypot(next.x - before.x, next.y - before.y) < 4) return;
    tapCandidate = null;
    pointers.set(event.pointerId, next);
    for (const id of pointers.keys()) {
      if (!box.hasPointerCapture(id)) box.setPointerCapture(id);
    }
    const after = anchor();
    move(before, after, Math.log2(after.span / before.span));
  });
  function release(event) {
    const isTap = event.type === 'pointerup' && tapCandidate && tapCandidate.id === event.pointerId && !preview
      && Math.hypot(event.clientX - tapCandidate.x, event.clientY - tapCandidate.y) < 6
      && performance.now() - tapCandidate.time < 500;
    if (tapCandidate?.id === event.pointerId) tapCandidate = null;
    if (pointers.delete(event.pointerId) && !pointers.size) finish();
    if (isTap && onTap && rect) onTap(event.clientX - rect.left, event.clientY - rect.top);
  }
  for (const type of ['pointerup', 'pointercancel']) box.addEventListener(type, release);
  box.addEventListener('lostpointercapture', event => {
    if (event.target === box) release(event);
  });
  box.addEventListener('pointerleave', event => {
    if (!box.hasPointerCapture(event.pointerId)) release(event);
  });
  box.addEventListener('wheel', event => {
    if (!getView()) return;
    event.preventDefault();
    if (pointers.size) return;
    if (!preview) rect = box.getBoundingClientRect();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
    const delta = Math.max(-.5, Math.min(.5, -event.deltaY * unit / 320));
    const at = point(event);
    move(at, at, delta);
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(finish, 140);
  }, { passive: false });

  return { finish, get active() { return Boolean(preview); } };
}
