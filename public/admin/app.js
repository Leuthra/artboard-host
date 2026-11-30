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
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.copy) {
    await navigator.clipboard.writeText(t.dataset.copy);
    const old = t.textContent;
    t.textContent = T.copied;
    setTimeout(() => (t.textContent = old), 1500);
  } else if (t.dataset.activate) {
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

async function handle(file) {
  if (!/\.zip$/i.test(file.name)) return alert(T.pickZip);
  drop.classList.add('busy');
  try {
    setStatus(T.opening, 0);
    const raw = await unzipAsync(new Uint8Array(await file.arrayBuffer()));
    const files = normalize(raw);
    if (!files.size) throw new Error(T.empty);
    const manifest = buildManifest(files);
    if (!manifest.screens.length) throw new Error(T.noHtml);

    const paths = [...files.keys()];
    const totalBytes = paths.reduce((n, p) => n + files.get(p).length, 0);
    const version = await api('POST', `/admin/api/projects/${window.PROJECT.id}/versions`, {
      note: $('#note').value,
      fileCount: paths.length,
      totalBytes,
    });

    // Upload in batches, a few at a time.
    const batches = [];
    let cur = [];
    let curBytes = 0;
    for (const p of paths) {
      const size = files.get(p).length;
      if (cur.length && (cur.length >= version.filesPerRequest || curBytes + size > 40e6)) {
        batches.push(cur);
        cur = [];
        curBytes = 0;
      }
      cur.push(p);
      curBytes += size;
    }
    if (cur.length) batches.push(cur);

    let done = 0;
    setStatus(t('uploading', { done: 0, total: paths.length }), 0);
    const queue = [...batches];
    const worker = async () => {
      while (queue.length) {
        const batch = queue.shift();
        const form = new FormData();
        for (const p of batch) form.append(p, new Blob([files.get(p)]), p.split('/').pop());
        await api('PUT', `/admin/api/versions/${version.id}/files`, form);
        done += batch.length;
        setStatus(t('uploading', { done, total: paths.length }), done / paths.length);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);

    setStatus(T.saving, 1);
    await api('POST', `/admin/api/versions/${version.id}/finalize`, { manifest });
    setStatus(t('done', { n: version.n, tabs: manifest.tabs.length, screens: manifest.screens.length }), 1);
    setTimeout(() => location.reload(), 900);
  } catch (err) {
    console.error(err);
    setStatus(t('failed', { msg: err.message }));
    drop.classList.remove('busy');
  }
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
