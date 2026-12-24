// Curate the interactions that changed in this build. Leave empty for a maintenance release.
const highlights = [
  { selector: '.bottom-nav [data-view="chart"]', label: 'Direct to a waypoint', action: 'enroute',
    text: 'On MAP › ENROUTE, tap a fix ahead and choose DIRECT TO. This updates AkiEFB only. Set your FMS separately.' },
  { selector: '.bottom-nav [data-view="plan"]', label: 'Track your shortcut',
    text: 'Open LOG to compare SKIPPED fixes, distance and ETA with the OFP. Tap EFB DCT × to cancel before reaching the target.' },
  { selector: '.bottom-nav [data-view="departure"]', label: 'Review your departure',
    text: 'On DEP, choose RWY › SID › TRANS. MATCH checks the OFP exit. Use REVIEW to check the route. ACTIVE marks your saved choice.' },
  { selector: '.bottom-nav [data-view="arrival"]', label: 'Check your arrival',
    text: 'On ARR, choose RWY › APP › STAR, then check both VIAs. MATCH fits the route and approach. ENTRY fits only the route.' },
  { selector: '#chart-heading', label: 'Fly heading up', action: 'chart-heading',
    text: 'On MAP › ENROUTE, tap N ↑ to keep the aircraft pointing up. Tap HDG ↑ to return to north up.' },
  { selector: '#chart-layers-toggle', label: 'Find your AIRAC cycle', action: 'map-sources',
    text: 'On MAP, open Layers to find AIRAC under Airways & Nav. Tap the AIRPORT MAP credit to see its sources.' },
];

// The header and bottom bar stay in view. Fit the card on the roomier side of the control.
export function spotlightLayout(rect, width, height, cardWidth) {
  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
  const left = Math.max(3, rect.left - 5);
  const right = Math.min(width - 3, rect.right + 5);
  const top = Math.max(3, rect.top - 4);
  const bottom = Math.min(height - 3, rect.bottom + 4);
  const center = (left + right) / 2;
  const cardLeft = clamp(center - cardWidth / 2, 12, width - cardWidth - 12);
  const below = height - bottom >= top;
  const offset = (below ? bottom : height - top) + 16;
  return {
    left, top, width: right - left, height: bottom - top, cardLeft, below, offset,
    arrow: clamp(center - cardLeft, 22, cardWidth - 22),
  };
}

export function bindUpdateTour({ read, write, currentLive, items = highlights }) {
  const $ = id => document.getElementById(id);
  const dialog = $('update-tour');
  const card = dialog.querySelector('.tour-card');
  const target = $('tour-target');
  const replay = $('settings-tour');
  const next = $('tour-next');
  const back = $('tour-back');
  const ofp = $('ofp-open');
  const progress = $('tour-progress');
  let key, pending = false, automatic = false, steps, index;
  const resize = new ResizeObserver(position);

  function position() {
    if (!dialog.open) return;
    const rect = steps[index].control.getBoundingClientRect();
    if (!rect.width || !rect.height) return close();
    const box = spotlightLayout(rect, dialog.clientWidth, dialog.clientHeight, card.offsetWidth);
    Object.assign(target.style, {
      left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px',
    });
    card.dataset.side = box.below ? 'below' : 'above';
    card.style.left = box.cardLeft + 'px';
    card.style.setProperty('--offset', box.offset + 'px');
    card.style.setProperty('--arrow', box.arrow + 'px');
  }

  function show(i) {
    index = i;
    const { control, label, text } = steps[i];
    target.setAttribute('aria-label', 'Open ' + label);
    $('tour-copy').textContent = text;
    back.hidden = i === 0;
    const last = i === steps.length - 1;
    $('tour-skip').hidden = last;
    next.textContent = last ? 'Done' : 'Next';
    for (const [n, dot] of [...progress.children].entries()) dot.classList.toggle('current', n === i);
    resize.disconnect();
    resize.observe(dialog);
    resize.observe(control);
    position();
    if (back.hidden || document.activeElement !== back) next.focus({ preventScroll: true });
  }

  function start(auto = false) {
    pending = false;
    automatic = auto;
    steps = items.map(step => {
      // Spotlight the control itself on the page, or the tab that opens it.
      let selector = step.selector;
      if (step.action === 'checklist' && $('workspace').hidden) selector = '.bottom-nav [data-view="overview"]';
      if (['chart-heading', 'map-sources'].includes(step.action) && $('chart-view').hidden) selector = '.bottom-nav [data-view="chart"]';
      return { ...step, control: document.querySelector(selector) };
    })
      .filter(({ control }) => control && !control.disabled && control.getClientRects().length);
    if (!steps.length) return;
    progress.replaceChildren(...steps.map(() => document.createElement('i')));
    dialog.showModal();
    show(0);
  }

  function close(acknowledge = false) {
    if (!dialog.open) return;
    automatic = false;
    resize.disconnect();
    dialog.close();
    if (acknowledge) write(key, true);
  }

  function moving() {
    const { fresh, snapshot } = currentLive();
    const sample = snapshot?.latest;
    return fresh && (sample?.onGround === false || sample?.groundSpeedMps > 2);
  }

  // Wait for the import/recovery flow. An operational alert always takes priority.
  function check() {
    const unavailable = !key || ofp.disabled;
    if (replay.hidden !== unavailable) replay.hidden = unavailable;
    if (!pending && !dialog.open) return;
    if (unavailable) return close();
    if (pending && (document.hidden || $('app-loader') || $('workspace').hidden)) return;
    if (document.querySelector('dialog[open]:not(#update-tour), .efb-alert-stage > :not([hidden])')) return close();
    if (!pending) return;
    // A second tab may have finished the tour while this one was in the background.
    if (moving() || read(key)) pending = false;
    else start(true);
  }

  const changes = new MutationObserver(check);
  for (const node of document.querySelectorAll('dialog:not(#update-tour), .efb-alert-stage > *, #ofp-open')) {
    changes.observe(node, { attributes: true, attributeFilter: ['open', 'hidden', 'disabled'] });
  }
  document.addEventListener('visibilitychange', check);
  replay.onclick = () => {
    $('settings-dialog').close();
    start();
  };
  target.onclick = () => {
    const { control, action } = steps[index];
    close(true);
    control.focus({ preventScroll: true });
    if (action !== 'map-sources' || control !== $('chart-layers-toggle')) control.click();
    if (action === 'enroute' && $('chart-view').hidden) $('gm-chart').click();
    if (action === 'checklist' && control !== $('checklist-open')) $('checklist-open')?.click();
    if (action === 'chart-heading' && control !== $('chart-heading')) {
      // MAP can default to the airport when the aircraft is on the ground.
      if ($('chart-view').hidden) $('gm-chart').click();
      $('chart-heading').focus({ preventScroll: true });
    }
    if (action === 'map-sources') {
      if ($('chart-view').hidden) $('gm-chart').click();
      const layers = $('chart-layers-toggle');
      if (layers.getAttribute('aria-expanded') !== 'true') layers.click();
    }
    if (action === 'deice') $('dep-deice')?.click();
    if (action === 'simulator' || action === 'backup') {
      const tab = $('settings-tab-' + action);
      tab.click();
      tab.focus({ preventScroll: true });
    }
  };
  next.onclick = () => index + 1 < steps.length ? show(index + 1) : close(true);
  back.onclick = () => show(index - 1);
  $('tour-skip').onclick = () => close(true);
  dialog.onclick = event => { if (event.target === dialog) close(true); };
  dialog.oncancel = event => { event.preventDefault(); close(true); };
  dialog.onkeydown = event => {
    event.stopPropagation();
    if (event.key === 'ArrowRight' && index + 1 < steps.length) show(index + 1);
    if (event.key === 'ArrowLeft' && index > 0) show(index - 1);
  };

  return {
    check,
    observe({ clientVersion, updateAvailable }) {
      // The remote version belongs to the reload banner until the new client actually loads.
      if (updateAvailable) {
        key = null;
        pending = false;
        replay.hidden = true;
        close();
        return;
      }
      // Live data may arrive after the initial version response.
      if (automatic && moving()) close();
      if (key || !clientVersion || !items.length) return;
      key = 'akiefb-update-tour:' + clientVersion;
      $('tour-version').textContent = 'v' + clientVersion;
      pending = true;
      check();
    },
  };
}
