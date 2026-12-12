// Read the document tied to this import, never the latest release or the live flight fields.
const $ = id => document.getElementById(id);
const dialog = $('ofp-reader');
const pages = $('ofp-pages');
let request, frame;

function stop() {
  request?.abort();
  request = frame = null;
  pages.replaceChildren();
  $('ofp-retry').onclick = null;
}

$('ofp-close').onclick = () => dialog.close();
dialog.addEventListener('close', () => { if (!dialog.open) stop(); });

function feedback(text, retry) {
  $('ofp-feedback').hidden = !text;
  $('ofp-status').textContent = text;
  $('ofp-retry').hidden = !retry;
  $('ofp-retry').onclick = retry ?? null;
}

// The bundled reader handles search, zoom, paging and view history per PDF fingerprint.
document.addEventListener('webviewerloaded', event => {
  if (!frame || event.detail.source !== frame.contentWindow) return;
  const source = event.detail.source;
  source.PDFViewerApplicationOptions.setAll({
    defaultUrl: '', defaultZoomValue: 'page-width', scrollModeOnLoad: 0, spreadModeOnLoad: 0,
    disablePreferences: true, enableScripting: false, annotationEditorMode: -1, annotationMode: 1,
    viewerCssTheme: document.documentElement.dataset.themeTone === 'day' ? 1 : 2,
  });
  const styles = getComputedStyle(dialog);
  const root = source.document.documentElement;
  for (const [token, color] of [['body-bg', 'bg'], ['toolbar-bg', 'panel'], ['toolbar-border', 'line']]) {
    root.style.setProperty('--' + token + '-color', styles.getPropertyValue('--' + color));
  }
  const app = source.PDFViewerApplication;
  app.initializedPromise.then(() => {
    if (source !== frame?.contentWindow) return;
    // The reader must remain bound to this import even when a file is dropped onto it.
    source.document.getElementById('secondaryOpenFile')?.setAttribute('hidden', '');
    source.document.getElementById('fileInput')?.setAttribute('disabled', '');
    source.document.addEventListener('drop', event => {
      event.preventDefault();
      event.stopPropagation();
    }, true);
    app.eventBus.on('pagesinit', () => { if (source === frame?.contentWindow) feedback(''); });
    app.eventBus.on('documenterror', () => { if (source === frame?.contentWindow) frame.onerror(); });
  });
});

// Parse in an inert template. Even without scripts a meta refresh or link could navigate a frame.
function originalHtml(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const node of template.content.querySelectorAll('script,meta,base,link,iframe,object,embed,form,svg,math,template')) node.remove();
  for (const node of template.content.querySelectorAll('*')) {
    for (const name of node.getAttributeNames()) {
      if (/^(?:on|href$|srcset$|ping$|contenteditable$|autofocus$)/i.test(name)) node.removeAttribute(name);
    }
  }
  return `<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">` + template.innerHTML;
}

export async function openOriginalOfp(imported) {
  if (!imported?.id) return;
  stop();
  const { signal } = request = new AbortController();
  const flight = imported.plan?.flight ?? imported.flight;
  $('ofp-title').textContent = [flight.airline?.callsign || flight.number, 'OFP'].filter(Boolean).join(' · ');
  $('ofp-version').textContent = '';
  if (!dialog.open) dialog.showModal();
  feedback('Loading original OFP…');
  const url = '/api/ofp/original?id=' + encodeURIComponent(imported.id);
  const retry = () => openOriginalOfp(imported);
  function failed() {
    if (signal.aborted) return;
    pages.replaceChildren();
    frame = null;
    feedback('Could not open this OFP.', retry);
  }
  async function showHtml() {
    try {
      const result = await fetch(url + '&format=html', { signal, cache: 'no-store' });
      if (!result.ok) return failed();
      const { html } = await result.json();
      if (signal.aborted || !html) return failed();
      const reader = frame = document.createElement('iframe');
      reader.title = 'Original OFP';
      reader.setAttribute('sandbox', '');
      reader.referrerPolicy = 'no-referrer';
      reader.onload = () => { if (frame === reader) feedback(''); };
      reader.srcdoc = originalHtml(html);
      pages.replaceChildren(reader);
    } catch { failed(); }
  }
  try {
    const response = await fetch(url + '&info=1', { signal, cache: 'no-store' });
    if (signal.aborted) return;
    if (response.status === 404) return feedback('No original document is available for this import.');
    if (!response.ok) return failed();
    const info = await response.json();
    if (signal.aborted) return;
    const stamp = info.generatedUnix && new Date(info.generatedUnix * 1000);
    $('ofp-version').textContent = [
      info.release != null && 'Release ' + info.release,
      stamp && stamp.toISOString().slice(0, 16).replace('T', ' ') + 'Z',
    ].filter(Boolean).join(' · ');
    if (info.format === 'html') return showHtml();
    const reader = frame = document.createElement('iframe');
    reader.title = 'Original OFP';
    reader.onerror = () => {
      if (frame !== reader) return;
      if (!info.hasHtml) return failed();
      frame = null;
      pages.replaceChildren();
      void showHtml();
    };
    reader.onload = () => {
      if (frame === reader && !reader.contentWindow.PDFViewerApplication) reader.onerror();
    };
    reader.src = '/vendor/pdfjs/web/viewer.html?file=' + encodeURIComponent(url + '&format=pdf');
    pages.replaceChildren(reader);
  } catch { failed(); }
}
