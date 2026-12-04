const $ = id => document.getElementById(id);
const catalog = $('docs-catalog');
const layout = $('docs-layout');
const files = $('docs-files');
const resize = $('docs-resize');
const frame = $('docs-pdf');
const bookmarkPanel = $('docs-bookmarks');
const bookmarkToggle = $('docs-bookmarks-toggle');
const bookmarkStatus = $('docs-bookmark-status');
const bookmarkName = $('docs-bookmark-name');
const bookmarkAdd = $('docs-bookmark-add');
const cloudSignIn = $('docs-cloud-signin');
const aircraftGroups = { B737NG: 'B737', 'B777-200-300': 'B777' };
const airlineNames = {
  CES: 'China Eastern',
  CHH: 'Hainan Airlines',
  CKK: 'China Cargo Airlines',
  CSC: 'Sichuan Airlines',
  CXA: 'Xiamen Airlines',
};
const manualTypes = {
  FCOM: 'Flight Crew Operations Manual',
  FCTM: 'Flight Crew Training Manual',
  QRH: 'Quick Reference Handbook',
  SOP: 'Standard Operating Procedures',
};
let activeManual, viewer, pendingCatalog, pendingLocalOnly;
let manuals = [];

document.addEventListener('webviewerloaded', event => {
  if (event.detail.source !== frame.contentWindow) return;
  event.detail.source.PDFViewerApplicationOptions.setAll({
    defaultUrl: '',
    defaultZoomValue: 'page-fit',
    scrollModeOnLoad: 0, // Vertical scrolling.
    spreadModeOnLoad: 1, // Pair pages 1–2, 3–4, and so on.
    disablePreferences: true,
    disableAutoFetch: true,
    disableStream: true,
    enableScripting: false,
    annotationEditorMode: -1,
    viewerCssTheme: 2,
  });
});

function showFiles(show) {
  files.hidden = resize.hidden = !show;
  $('docs-files-toggle').setAttribute('aria-expanded', String(show));
  layout.classList.toggle('files-collapsed', !show);
}

$('docs-files-toggle').onclick = () => showFiles(files.hidden);

function setPanelWidth(width) {
  const max = Math.min(400, Math.floor(layout.clientWidth * .48));
  const next = Math.max(Math.min(180, max), Math.min(max, Math.round(width)));
  layout.style.setProperty('--docs-files-width', `${next}px`);
  resize.setAttribute('aria-valuemin', String(Math.min(180, max)));
  resize.setAttribute('aria-valuemax', String(max));
  resize.setAttribute('aria-valuenow', String(next));
}

resize.onpointerdown = event => {
  if (event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  resize.setPointerCapture(event.pointerId);
};
resize.onpointermove = event => {
  if (resize.hasPointerCapture(event.pointerId)) setPanelWidth(event.clientX - layout.getBoundingClientRect().left);
};
resize.onkeydown = event => {
  const step = { ArrowLeft: -24, ArrowRight: 24, Home: -400, End: 400 }[event.key];
  if (step === undefined) return;
  event.preventDefault();
  setPanelWidth(files.offsetWidth + step);
};

function renderCatalog() {
  const expanded = new Map([...catalog.children].map(group => [group.dataset.aircraft, group.open]));
  const groups = new Map();
  catalog.replaceChildren();
  for (const manual of manuals) {
    const aircraft = /^A3(?:18|19|20|21)(?:-A3(?:18|19|20|21))*$/u.test(manual.aircraft)
      ? 'A320 Series' : (aircraftGroups[manual.aircraft] ?? manual.aircraft);
    let group = groups.get(aircraft);
    if (!group) {
      group = document.createElement('details');
      group.dataset.aircraft = aircraft;
      group.open = expanded.get(aircraft) ?? false;
      const heading = document.createElement('summary');
      heading.textContent = aircraft;
      group.append(heading);
      groups.set(aircraft, group);
      catalog.append(group);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'docs-file';
    button.title = manual.title ?? `${manual.airline} ${manual.aircraft} ${manual.type}`;
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-current', String(manual.id === activeManual?.id));
    const airline = document.createElement('span');
    airline.textContent = manual.title ?? manual.airline;
    const type = document.createElement('span');
    type.textContent = manual.type;
    type.dataset.type = manual.type;
    type.className = 'docs-tag';
    button.append(airline, type);
    button.onclick = () => {
      if (activeManual?.id !== manual.id || !viewer) openManual(manual);
      catalog.querySelector('[aria-current=true]')?.setAttribute('aria-current', 'false');
      button.setAttribute('aria-current', 'true');
      if (matchMedia('(max-width:650px)').matches) {
        showFiles(false);
        $('docs-files-toggle').focus();
      }
    };
    group.append(button);
  }
}

export function refreshDocs({ localOnly = false } = {}) {
  if (pendingCatalog) return pendingLocalOnly && !localOnly
    ? pendingCatalog.then(() => refreshDocs()) : pendingCatalog;
  pendingLocalOnly = localOnly;
  pendingCatalog = (async () => {
    const status = $('docs-catalog-status');
    try {
      const response = await fetch(localOnly ? '/api/manuals?local=1' : '/api/manuals');
      if ([401, 403, 503].includes(response.status)) {
        const payload = await response.json().catch(() => ({}));
        const code = payload.code;
        manuals = [];
        renderCatalog();
        if (activeManual) {
          activeManual = viewer = null;
          frame.hidden = true;
          frame.removeAttribute('src');
          $('docs-current').textContent = '';
          $('docs-reader-status').textContent = 'Select a manual to open it.';
          bookmarkToggle.disabled = bookmarkAdd.disabled = true;
          showBookmarks(false);
        }
        $('docs-count').textContent = '—';
        const canSignIn = response.status === 401 && code === 'sign-in' && payload.launcher !== false;
        cloudSignIn.hidden = !canSignIn;
        if (canSignIn) cloudSignIn.textContent = 'Sign in with GitHub';
        status.textContent = code === 'windows-only' ? 'DOCS is available on the Windows host.'
          : code === 'repository-access' ? 'Your GitHub account does not have access to the manuals repository.'
          : response.status === 503 ? 'Could not verify GitHub access. Check your connection and retry.'
          : canSignIn ? 'Sign in with GitHub or open the Manuals tab in AkiEFB Bridge to manage manuals.'
          : 'Start AkiEFBBridge.exe and sign in from the Manuals tab to access manuals.';
        return;
      }
      if (!response.ok) throw new Error();
      const next = await response.json();
      if (JSON.stringify(next) !== JSON.stringify(manuals)) {
        manuals = next;
        renderCatalog();
      }
      $('docs-count').textContent = manuals.length;
      const cloud = response.headers.get('X-AkiEFB-Cloud-Manuals');
      cloudSignIn.hidden = cloud !== 'sign-in';
      status.textContent = cloud === 'unavailable'
        ? 'Could not reach the GitHub manual library.'
        : cloud === 'launcher-required' ? 'Start AkiEFBBridge.exe to access cloud manuals.'
        : manuals.length || cloud === 'sign-in' ? '' : 'No manuals found.';
    } catch {
      status.textContent = 'Unable to load the manual library. Reopen DOCS to retry.';
    }
  })().finally(() => { pendingCatalog = null; });
  return pendingCatalog;
}

cloudSignIn.onclick = async () => {
  cloudSignIn.disabled = true;
  const status = $('docs-catalog-status');
  try {
    let response = await fetch('/api/github/login', { method: 'POST' });
    if (!response.ok) throw new Error();
    status.textContent = 'Complete GitHub sign-in in AkiEFB Bridge.';
    while ((await response.json()).requested && !$('docs-view').hidden) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      response = await fetch('/api/github/login', { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error();
    }
    if (!$('docs-view').hidden) await refreshDocs();
  } catch {
    status.textContent = 'Could not open GitHub sign-in. Check that AkiEFB Bridge is running.';
  } finally {
    cloudSignIn.disabled = false;
  }
};

function openManual(manual) {
  activeManual = manual;
  viewer = null;
  showBookmarks(false);
  bookmarkToggle.disabled = true;
  bookmarkAdd.disabled = true;
  bookmarkName.value = '';
  const airline = airlineNames[manual.airline] ?? manual.airline;
  const type = manualTypes[manual.type] ?? manual.type;
  $('docs-current').textContent = manual.title ?? `${airline} ${manual.aircraft} ${type}`;
  $('docs-reader-status').textContent = 'Loading PDF… Please wait. Large manuals may take a moment.';
  const pdf = `/api/manuals/${encodeURIComponent(manual.id)}`;
  const src = `/vendor/pdfjs/web/viewer.html?file=${encodeURIComponent(pdf)}`;
  frame.hidden = false;
  frame.src = src;
}

frame.addEventListener('load', async () => {
  if (!activeManual) return;
  const app = frame.contentWindow.PDFViewerApplication;
  const file = new URL(frame.contentWindow.location.href).searchParams.get('file');
  const requested = activeManual;
  if (file !== `/api/manuals/${encodeURIComponent(requested.id)}`) return;
  const status = $('docs-reader-status');
  if (!app) {
    status.textContent = 'Unable to start the PDF reader.';
    return;
  }
  await app.initializedPromise;
  if (activeManual !== requested || app !== frame.contentWindow.PDFViewerApplication) return;
  const stillOpen = () => activeManual === requested && app === frame.contentWindow.PDFViewerApplication;
  let failed = false;
  const ready = () => {
    if (!stillOpen() || viewer === app.pdfViewer) return;
    viewer = app.pdfViewer;
    bookmarkToggle.disabled = bookmarkAdd.disabled = false;
    viewer.onePageRendered?.then(() => {
      if (!stillOpen() || failed) return;
      status.textContent = '';
      if (requested.id.startsWith('github:')) {
        fetch(`${file}/cache`, { method: 'POST' }).catch(() => {});
      }
    }, () => {});
  };
  app.eventBus.on('pagesinit', ready);
  app.eventBus.on('documenterror', () => {
    if (!stillOpen()) return;
    failed = true;
    status.textContent = 'Unable to open this manual. Select it again to retry.';
  });
  if (app.pdfViewer.pagesCount) ready();
});

function storageKey() {
  return `akiefb-docs-bookmarks:${activeManual.bookmarkId ?? activeManual.id}`;
}

function readBookmarks() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey()));
    return Array.isArray(saved) ? saved.filter(item =>
      typeof item?.name === 'string' && Number.isInteger(item.page) && item.page > 0) : [];
  } catch {
    return [];
  }
}

function saveBookmarks(bookmarks) {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(bookmarks));
    return true;
  } catch {
    bookmarkStatus.textContent = 'Bookmarks could not be saved in this browser.';
    return false;
  }
}

function renderBookmarks() {
  const list = $('docs-bookmark-list');
  const bookmarks = readBookmarks();
  list.replaceChildren();
  bookmarkStatus.textContent = bookmarks.length ? '' : 'No bookmarks for this manual.';
  for (const [index, bookmark] of bookmarks.entries()) {
    const row = document.createElement('li');
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.textContent = `${bookmark.name} · p. ${bookmark.page}`;
    jump.onclick = () => {
      if (bookmark.page > viewer.pagesCount) {
        bookmarkStatus.textContent = 'This page is unavailable in the current manual.';
        return;
      }
      viewer.currentPageNumber = bookmark.page;
      showBookmarks(false);
      frame.focus();
    };
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove bookmark ${bookmark.name}`);
    remove.onclick = () => {
      if (saveBookmarks(bookmarks.filter((_, item) => item !== index))) {
        renderBookmarks();
        bookmarkName.focus();
      }
    };
    row.append(jump, remove);
    list.append(row);
  }
}

function showBookmarks(show) {
  bookmarkPanel.hidden = !show;
  bookmarkToggle.setAttribute('aria-expanded', String(show));
  if (show) {
    renderBookmarks();
    bookmarkName.focus();
  }
}

bookmarkToggle.onclick = () => showBookmarks(bookmarkPanel.hidden);
bookmarkPanel.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  showBookmarks(false);
  bookmarkToggle.focus();
});

$('docs-bookmark-form').onsubmit = event => {
  event.preventDefault();
  const name = bookmarkName.value.trim();
  if (!name || !viewer) return;
  const bookmarks = readBookmarks();
  if (saveBookmarks([...bookmarks, { name, page: viewer.currentPageNumber }])) {
    bookmarkName.value = '';
    renderBookmarks();
  }
};
