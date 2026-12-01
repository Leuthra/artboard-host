import { unzip } from './fflate.js';

const $ = (s) => document.querySelector(s);
const T = window.T || {};
const t = (key, vars = {}) => Object.entries(vars).reduce((str, [k, v]) => str.replaceAll(`{${k}}`, v), T[key] || key);

document.addEventListener('submit', (e) => {
  const msg = e.target.dataset.confirm;
  if (msg && !confirm(msg)) e.preventDefault();
});
const api = async (method, url, body) => {
  const res = await fetch(url, {
    method,
    headers: body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
};

// ---------- copy / activate / delete ----------

document.addEventListener('click', async (e) => {
  const copy = e.target.closest('[data-copy]');
  if (copy) {
    await navigator.clipboard.writeText(copy.dataset.copy);
    const old = copy.textContent;
    copy.textContent = T.copied;
    setTimeout(() => (copy.textContent = old), 1500);
    return;
  }
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.activate) {
    t.disabled = true;
    await api('POST', `/admin/api/versions/${t.dataset.activate}/activate`).catch((err) => alert(err.message));
    location.reload();
  } else if (t.dataset.delete) {
    if (!confirm(T.confirmDeleteVersion)) return;
    t.disabled = true;
    await api('DELETE', `/admin/api/versions/${t.dataset.delete}`).catch((err) => alert(err.message));
    location.reload();
  }
});

// ---------- upload ----------

const drop = $('#drop');
if (drop) {
  const input = $('#zip');
  $('#pick').addEventListener('click', () => input.click());
  drop.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && input.click());
  input.addEventListener('change', () => input.files[0] && handle(input.files[0]));
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = e.dataTransfer.files[0];
    if (f) handle(f);
  });
}

function setStatus(text, ratio) {
  $('#progress').hidden = false;
  $('#status').textContent = text;
  if (ratio !== undefined) $('#progress .bar span').style.width = `${Math.round(ratio * 100)}%`;
}

const unzipAsync = (buf) => new Promise((ok, fail) => unzip(buf, (err, out) => (err ? fail(err) : ok(out))));

/** PUT with upload progress (fetch cannot report it). */
function putWithProgress(url, form, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      xhr.status < 300 ? resolve(data) : reject(new Error(data.error || `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error('Network error'));
    xhr.send(form);
  });
}

const BATCH_BYTES = 8e6;

const SLIDES_FILE = /\.(pptx?|key|odp)$/i;

/** PowerPoint and similar go through the server's converter and continue as a PDF. */
async function convertToPdf(file) {
  setStatus(T.converting, 0);
  const form = new FormData();
  form.append('file', file, file.name);
  const res = await fetch('/admin/api/convert', { method: 'POST', body: form });
  if (res.status === 501) throw new Error(T.noConverter);
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
  return new File([await res.blob()], file.name.replace(SLIDES_FILE, '.pdf'), { type: 'application/pdf' });
}

async function handle(file) {
  if (!/\.(zip|html?|pdf)$/i.test(file.name) && !SLIDES_FILE.test(file.name)) return alert(T.pickZip);
  drop.classList.add('busy');
  try {
    if (SLIDES_FILE.test(file.name)) file = await convertToPdf(file);
    setStatus(T.opening, 0);
    const buf = new Uint8Array(await file.arrayBuffer());
    const files = /\.zip$/i.test(file.name)
      ? normalize(await unzipAsync(buf))
      : new Map([[/\.pdf$/i.test(file.name) ? 'document.pdf' : 'index.html', buf]]);
    if (!files.size) throw new Error(T.empty);
    const manifest = buildManifest(files);
    if (!manifest.screens.length && !manifest.file) throw new Error(T.noHtml);
    clean(files, manifest);

    const paths = [...files.keys()];
    const totalBytes = paths.reduce((n, p) => n + files.get(p).length, 0);
    const version = await api('POST', `/admin/api/projects/${window.PROJECT.id}/versions`, {
      note: $('#note').value,
      fileCount: paths.length,
      totalBytes,
    });

    // Upload in batches (by count and size), a few at a time.
    const batches = [];
    let cur = [];
    let curBytes = 0;
    for (const p of paths) {
      const size = files.get(p).length;
      if (cur.length && (cur.length >= version.filesPerRequest || curBytes + size > BATCH_BYTES)) {
        batches.push({ paths: cur, bytes: curBytes });
        cur = [];
        curBytes = 0;
      }
      cur.push(p);
      curBytes += size;
    }
    if (cur.length) batches.push({ paths: cur, bytes: curBytes });

    let doneFiles = 0;
    const sent = new Map(); // batch → bytes sent so far
    const report = () => {
      const bytes = [...sent.values()].reduce((a, b) => a + b, 0);
      const mb = (n) => (n / 1e6).toFixed(1);
      setStatus(t('uploading', { done: doneFiles, total: paths.length }) + ` · ${mb(bytes)} / ${mb(totalBytes)} MB`, bytes / Math.max(totalBytes, 1));
    };
    report();
    const queue = [...batches];
    const worker = async () => {
      while (queue.length) {
        const batch = queue.shift();
        const form = new FormData();
        for (const p of batch.paths) form.append(p, new Blob([files.get(p)]), p.split('/').pop());
        await putWithProgress(`/admin/api/versions/${version.id}/files`, form, (ratio) => {
          sent.set(batch, ratio * batch.bytes);
          report();
        });
        sent.set(batch, batch.bytes);
        doneFiles += batch.paths.length;
        report();
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);

    setStatus(T.saving, 1);
    await api('POST', `/admin/api/versions/${version.id}/finalize`, { manifest });
    const msg =
      manifest.kind === 'deck'
        ? t('doneDeck', { n: version.n, n2: manifest.slides.length })
        : manifest.kind === 'pdf'
          ? t('donePdf', { n: version.n })
          : t('done', { n: version.n, tabs: manifest.tabs.length, screens: manifest.screens.length });
    setStatus(msg, 1);
    setTimeout(() => location.reload(), 900);
  } catch (err) {
    console.error(err);
    setStatus(t('failed', { msg: err.message }));
    drop.classList.remove('busy');
  }
}

const enc = new TextEncoder();
const TEXT_FILE = /\.(html?|css|m?js|svg|json|txt)$/i;

/**
 * Prepares files for hosting:
 * - speaker notes are removed from a deck's HTML (they live in the manifest; the admin decides who sees them)
 * - identifiers the design tool left in its own CSS (".mc-claude-…", "--font-anthropic-…") are renamed, so the
 *   page source does not show where it was made. Plain words in the content are left alone.
 */
function clean(files, manifest) {
  const scrub = (src) =>
    src
      .replace(/[A-Za-z0-9_-]*(?:claude|anthropic)[A-Za-z0-9_-]*/gi, (tok) =>
        /^(claude|anthropic)$/i.test(tok) ? tok : tok.replace(/claude/gi, 'cdx').replace(/anthropic/gi, 'apx'),
      )
      // The tool's own UI fonts ("Anthropic Sans …") are referenced by name but never loaded.
      .replace(/(["'])Anthropic Sans/g, '$1Apx Sans');
  for (const [path, data] of files) {
    if (!TEXT_FILE.test(path)) continue;
    const before = dec.decode(data);
    let after = scrub(before);
    if (manifest.kind === 'deck' && path === manifest.file) after = after.replace(/\sdata-speaker-notes="[^"]*"/g, '');
    if (after !== before) files.set(path, enc.encode(after));
  }
}

/** A Claude Design presentation: one HTML file with <section class="deck-slide"> slides. */
function findDeck(files) {
  for (const path of files.keys()) {
    if (!/\.html?$/i.test(path) || path.startsWith('_runtime/')) continue;
    const html = text(files, path);
    if (!/deck-slide|hz:slide-selector/.test(html)) continue;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const meta = (name) => doc.querySelector(`meta[name="${name}"]`)?.getAttribute('content');
    let els = [...doc.querySelectorAll('section.deck-slide')];
    if (!els.length && meta('hz:slide-selector')) {
      try {
        els = [...doc.querySelectorAll(meta('hz:slide-selector'))];
      } catch {}
    }
    if (!els.length) continue;
    const slides = els.map((el, i) => ({
      title: (el.dataset.label || el.querySelector('h1,h2,h3')?.textContent || `Slide ${i + 1}`).trim().replace(/\s+/g, ' '),
      notes: el.dataset.speakerNotes?.trim() || undefined,
    }));
    return {
      kind: 'deck',
      source: 'deck',
      tabs: [],
      screens: [],
      entry: null,
      file: path,
      w: Number(meta('hz:canvas-width')) || 1920,
      h: Number(meta('hz:canvas-height')) || 1080,
      slides,
    };
  }
  return null;
}

/** Drop junk and a single shared top-level folder (e.g. "Project Name/…"). */
function normalize(raw) {
  let entries = Object.entries(raw).filter(
    ([p, data]) => !p.endsWith('/') && data && !/(^|\/)(__MACOSX|\.[^/]*)(\/|$)/.test(p) && !/(^|\/)Thumbs\.db$/i.test(p),
  );
  const tops = new Set(entries.map(([p]) => (p.includes('/') ? p.split('/')[0] : '')));
  if (tops.size === 1 && !tops.has('')) {
    const top = [...tops][0] + '/';
    entries = entries.map(([p, d]) => [p.slice(top.length), d]);
  }
  return new Map(entries);
}

const dec = new TextDecoder();
const text = (files, p) => dec.decode(files.get(p));

function previewSize(html) {
  const m = html.match(/"\$preview"\s*:\s*\{\s*"width"\s*:\s*(\d+)\s*,\s*"height"\s*:\s*(\d+)/);
  if (m) return { w: +m[1], h: +m[2] };
  const vp = html.match(/<meta[^>]+name=["']viewport["'][^>]+width=(\d+)/i);
  return { w: vp ? +vp[1] : 1440, h: 900 };
}

function htmlTitle(html, file) {
  const m = html.match(/<title>([^<]*)<\/title>/i);
  const t = m && new DOMParser().parseFromString(m[1], 'text/html').documentElement.textContent.trim();
  return t || file.replace(/(\.dc)?\.html?$/i, '').split('/').pop();
}

function buildManifest(files) {
  const deck = findDeck(files);
  if (deck) return deck;
  const htmlCount = [...files.keys()].filter((p) => /\.html?$/i.test(p)).length;
  const pdfs = [...files.keys()].filter((p) => /\.pdf$/i.test(p));
  if (!htmlCount && pdfs.length) return { kind: 'pdf', source: 'pdf', tabs: [], screens: [], entry: null, file: pdfs[0] };

  const htmlFiles = [...files.keys()].filter((p) => /\.html?$/i.test(p) && !p.startsWith('_runtime/'));
  const screen = (file, tab, title) => {
    const html = text(files, file);
    return { file, tab, title: title || htmlTitle(html, file), ...previewSize(html) };
  };

  // 1. Claude Design canvas: pages = tabs, artboards = screens.
  if (files.has('canvas.json')) {
    try {
      const canvas = JSON.parse(text(files, 'canvas.json'));
      const tabs = (canvas.pages || []).map((p) => ({ id: String(p.id), name: String(p.name || p.id) }));
      const order = new Map(tabs.map((t, i) => [t.id, i]));
      const boards = (canvas.artboards || [])
        .filter((a) => a.file && files.has(a.file))
        .sort((a, b) => (order.get(a.page) ?? 1e9) - (order.get(b.page) ?? 1e9) || (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0));
      // Artboards without a page keep an unknown tab id; the server places them in the first tab.
      const screens = boards.map((a) => {
        const s = screen(a.file, String(a.page), a.title);
        if (a.w && a.h) Object.assign(s, { w: a.w, h: a.h });
        return s;
      });
      addLeftovers(screens, tabs, htmlFiles, screen);
      const launchTab = canvas.launch?.page;
      const entry =
        (canvas.launch?.file && files.has(canvas.launch.file) && canvas.launch.file) ||
        screens.find((s) => s.tab === launchTab)?.file ||
        screens[0]?.file ||
        null;
      return { source: 'canvas', tabs: tabs.filter((t) => screens.some((s) => s.tab === t.id)), screens, entry };
    } catch (err) {
      console.warn('canvas.json unreadable, falling back', err);
    }
  }

  // 2. README with "### Section" headings and "- `File.html` — Title" lines.
  const readme = [...files.keys()].find((p) => /^readme\.md$/i.test(p));
  if (readme) {
    const tabs = [];
    const screens = [];
    let tab = null;
    for (const line of text(files, readme).split('\n')) {
      const h = line.match(/^#{2,4}\s+(.+?)\s*$/);
      if (h) {
        tab = { id: `t${tabs.length}`, name: h[1] };
        tabs.push(tab);
        continue;
      }
      const item = line.match(/^\s*[-*]\s+`([^`]+\.html?)`\s*(?:[—–-]\s*(.+))?$/i);
      if (item && tab && files.has(item[1]) && !screens.some((s) => s.file === item[1])) screens.push(screen(item[1], tab.id, item[2]?.trim()));
    }
    if (screens.length) {
      addLeftovers(screens, tabs, htmlFiles, screen);
      return { source: 'readme', tabs: tabs.filter((t) => screens.some((s) => s.tab === t.id)), screens, entry: screens[0].file };
    }
  }

  // 3. Plain HTML: one tab per folder.
  const tabs = [];
  const screens = htmlFiles.sort().map((f) => {
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
    const id = dir || 'root';
    if (!tabs.some((x) => x.id === id)) tabs.push({ id, name: dir || T.pagesTab });
    return screen(f, id);
  });
  const entry = htmlFiles.find((f) => /^index\.html?$/i.test(f)) || screens[0]?.file || null;
  return { source: 'html', tabs, screens, entry };
}

/** HTML files that the canvas/README did not mention end up in an "Other" tab. */
function addLeftovers(screens, tabs, htmlFiles, screen) {
  const known = new Set(screens.map((s) => s.file));
  const rest = htmlFiles.filter((f) => !known.has(f));
  if (!rest.length) return;
  tabs.push({ id: '__other', name: T.otherTab });
  for (const f of rest.sort()) screens.push(screen(f, '__other'));
}

// ---------- link preview image (1200×630 card, drawn here so the server needs no image library) ----------

function drawCard(og) {
  const c = document.createElement('canvas');
  c.width = 1200;
  c.height = 630;
  const g = c.getContext('2d');
  g.fillStyle = '#141416';
  g.fillRect(0, 0, 1200, 630);
  g.fillStyle = og.color || '#0D99FF';
  g.fillRect(0, 0, 1200, 10);
  g.beginPath();
  g.arc(1060, 520, 260, 0, Math.PI * 2);
  g.globalAlpha = 0.12;
  g.fill();
  g.globalAlpha = 1;
  const font = (w, px) => `${w} ${px}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  g.fillStyle = og.color || '#0D99FF';
  g.fillRect(80, 92, 22, 22);
  g.fillStyle = '#d8d8dc';
  g.font = font(600, 28);
  g.fillText(og.brand, 118, 113);
  // Title, wrapped to at most three lines.
  g.fillStyle = '#ffffff';
  let size = 76;
  const words = og.title.split(/\s+/);
  let lines;
  do {
    g.font = font(800, size);
    lines = [];
    let line = '';
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (g.measureText(test).width > 1040 && line) {
        lines.push(line);
        line = w;
      } else line = test;
    }
    lines.push(line);
    size -= 6;
  } while (lines.length > 3 && size > 40);
  lines.slice(0, 3).forEach((l, i) => g.fillText(l, 80, 250 + i * (size + 14)));
  g.fillStyle = '#a0a0a8';
  g.font = font(500, 30);
  g.fillText([og.client, og.kind].filter(Boolean).join('  ·  '), 80, 540);
  return new Promise((ok) => c.toBlob(ok, 'image/png'));
}

async function uploadOg(blob) {
  const res = await fetch(`/admin/api/projects/${window.PROJECT.id}/og`, { method: 'PUT', body: blob });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
}

const og = window.PROJECT?.og;
if (og) {
  if (og.stale) drawCard(og).then(uploadOg).catch(console.error);
  $('#ogRegen')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    await drawCard(og).then(uploadOg).catch((err) => alert(err.message));
    location.reload();
  });
}
$('#ogFile')?.addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  await uploadOg(f).catch((err) => alert(err.message));
  location.reload();
});

// ---------- downloadable assets ----------

const assetDrop = $('#assetDrop');
if (assetDrop) {
  const input = $('#assetFiles');
  const send = async (files) => {
    if (!files.length) return;
    $('#assetStatus').textContent = T.uploadingAssets;
    const form = new FormData();
    for (const f of files) form.append('file', f, f.name);
    const res = await fetch(`/admin/api/projects/${window.PROJECT.id}/assets`, { method: 'PUT', body: form });
    if (!res.ok) return ($('#assetStatus').textContent = `${T.failed.replace('{msg}', res.status)}`);
    location.hash = 'assets';
    location.reload();
  };
  $('#assetPick').addEventListener('click', () => input.click());
  input.addEventListener('change', () => send([...input.files]));
  assetDrop.addEventListener('dragover', (e) => {
    e.preventDefault();
    assetDrop.classList.add('over');
  });
  assetDrop.addEventListener('dragleave', () => assetDrop.classList.remove('over'));
  assetDrop.addEventListener('drop', (e) => {
    e.preventDefault();
    assetDrop.classList.remove('over');
    send([...e.dataTransfer.files]);
  });
}
