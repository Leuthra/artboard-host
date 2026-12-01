// Presentation viewer for decks (one HTML file with slides) and PDFs.
const D = window.VIEWER;
const app = document.getElementById('app');
const T = D.t || {};
const t = (key, vars = {}) => Object.entries(vars).reduce((str, [k, v]) => str.replaceAll(`{${k}}`, v), T[key] ?? key);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const isDeck = D.kind === 'deck';
const isSmall = () => matchMedia('(max-width: 700px)').matches;

const I = {
  panel: '<path d="M3 4h14v12H3zM8 4v12"/>',
  left: '<path d="m12 5-5 5 5 5"/>',
  right: '<path d="m8 5 5 5-5 5"/>',
  restart: '<path d="M4 10a6 6 0 1 0 2-4.5M4 4v3h3"/>',
  grid: '<path d="M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z"/>',
  full: '<path d="M4 8V4h4M16 8V4h-4M4 12v4h4M16 12v4h-4"/>',
  more: '<circle cx="5" cy="10" r="1.3"/><circle cx="10" cy="10" r="1.3"/><circle cx="15" cy="10" r="1.3"/>',
  notes: '<path d="M5 3.5h10v13H5zM7.5 7h5M7.5 10h5M7.5 13h3"/>',
  close: '<path d="m5 5 10 10M15 5 5 15"/>',
  search: '<circle cx="9" cy="9" r="5"/><path d="m13 13 4 4"/>',
  link: '<path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.8.8M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.8-.8"/>',
};
const icon = (n) => `<svg viewBox="0 0 20 20" aria-hidden="true">${I[n]}</svg>`;

// ---------- state ----------

const prefs = (() => {
  try {
    return JSON.parse(localStorage.getItem('pv:prefs') || '{}');
  } catch {
    return {};
  }
})();
const state = {
  index: 0, // 0-based
  count: D.slides.length,
  grid: false,
  panel: false,
  notes: false,
  bg: ['dark', 'gray', 'light'].includes(prefs.bg) ? prefs.bg : 'dark',
  ratio: D.w / D.h,
};
const hasNotes = D.slides.some((s) => s.notes);
const label = (i) => D.slides[i]?.title || t(isDeck ? 'slideN' : 'pageN', { n: i + 1 });

// ---------- layout ----------

const brand = D.brand.logo ? `<img src="${esc(D.brand.logo)}" alt="${esc(D.brand.name)}">` : `<span class="dot" title="${esc(D.brand.name)}"></span>`;
app.innerHTML = `
<header class="bar">
  <div class="l">
    <button class="ib" data-act="panel" title="${esc(T.slideList)}">${icon('panel')}</button>
    ${D.brand.home ? `<a class="brand" href="${esc(D.brand.home)}" target="_blank" rel="noopener">${brand}</a>` : `<span class="brand">${brand}</span>`}
    <span class="ttl">${esc(D.title)}</span>
  </div>
  <div class="c"><span class="num" id="num"></span><span class="scr" id="scr"></span></div>
  <div class="r">
    ${hasNotes ? `<button class="ib" data-act="notes" title="${esc(T.speakerNotes)}">${icon('notes')}</button>` : ''}
    ${window.Collab.buttons()}
    <button class="ib" data-menu="options" title="${esc(T.options)}">${icon('more')}</button>
    <button class="ib" data-act="grid" title="${esc(T.allSlides)}">${icon('grid')}</button>
    <button class="ib hide-s" data-act="full" title="${esc(T.fullscreen)}">${icon('full')}</button>
  </div>
</header>
<aside class="side" id="side">
  <div class="sh"><span>${esc(isDeck ? T.slides : T.pages)}</span><button class="ib" data-act="panel" title="${esc(T.close)}">${icon('close')}</button></div>
  <nav id="nav" class="slide-nav"></nav>
</aside>
<main class="stage" id="stage">
  <div class="present" id="present"><div class="holder slide-box" id="box"></div></div>
  <div class="grid" id="grid" hidden></div>
  <div class="notes" id="notesPanel" hidden></div>
  <div class="pill" id="pill">
    <button class="ib" data-act="prev" title="${esc(T.prev)}">${icon('left')}</button>
    <span id="count"></span>
    <button class="ib" data-act="next" title="${esc(T.next)}">${icon('right')}</button>
    <i></i>
    <button class="ib" data-act="restart" title="${esc(T.restart)}">${icon('restart')}</button>
  </div>
</main>
<div class="menu" id="menu" hidden></div>
<div class="toast" id="toast" hidden></div>`;

const $ = (id) => document.getElementById(id);
const box = $('box');
const stage = $('stage');

// ---------- the slide itself ----------

let frame = null; // deck iframe
let pdf = null; // pdf.js document
let canvas = null;

/** Size of the 16:9 (or whatever the deck uses) box that fits the stage. */
function boxSize() {
  const pad = getComputedStyle($('present'));
  const W = stage.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight);
  const H = stage.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom) - (state.notes ? $('notesPanel').offsetHeight : 0);
  const w = Math.max(100, Math.min(W, H * state.ratio));
  return { w: Math.floor(w), h: Math.floor(w / state.ratio) };
}

function layout() {
  const { w, h } = boxSize();
  box.style.width = `${w}px`;
  box.style.height = `${h}px`;
  if (pdf) renderPage();
  window.Collab?.refresh();
}
new ResizeObserver(() => !state.grid && layout()).observe(stage);

// Hide the deck's own page counter; the viewer shows its own.
const DECK_CSS = '.deck-pager{display:none!important}';
function hideDeckChrome(doc) {
  if (!doc || doc.getElementById('__pv-deck')) return;
  const st = doc.createElement('style');
  st.id = '__pv-deck';
  st.textContent = DECK_CSS;
  doc.head.appendChild(st);
}

function setupDeck() {
  box.innerHTML = `<iframe id="frame" title="${esc(D.title)}" allow="fullscreen"></iframe><div class="pins" id="pins"></div>`;
  frame = $('frame');
  frame.src = `${D.src}#${state.index + 1}`;
  frame.addEventListener('load', () => {
    const win = frame.contentWindow;
    hideDeckChrome(frame.contentDocument);
    // The deck's own player moves between slides (keys, clicks, swipes) and writes "#<n>" to its URL,
    // mostly with history.replaceState, which fires no event. Follow both ways it can change.
    const sync = () => {
      const n = Number(/^#(\d+)$/.exec(win.location.hash)?.[1]);
      if (n && n - 1 !== state.index) {
        state.index = Math.min(Math.max(n - 1, 0), state.count - 1);
        render(false);
      }
    };
    win.addEventListener('hashchange', sync);
    for (const fn of ['pushState', 'replaceState']) {
      const orig = win.history[fn];
      win.history[fn] = function (...args) {
        const out = orig.apply(this, args);
        setTimeout(sync);
        return out;
      };
    }
    frame.contentDocument.addEventListener('keydown', (e) => {
      if (['g', 'n', 'f', 'l', 'Escape'].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) onKey(e);
    });
  });
}

/** Steps through the deck with its own player, so build animations inside a slide still play. */
function deckStep(dir) {
  const win = frame?.contentWindow;
  if (!win) return;
  win.dispatchEvent(new KeyboardEvent('keydown', { key: dir > 0 ? 'ArrowRight' : 'ArrowLeft', bubbles: true }));
}

function deckGo(index) {
  if (frame?.contentWindow) frame.contentWindow.location.hash = `#${index + 1}`;
}

async function setupPdf() {
  box.innerHTML = '<canvas id="page"></canvas><div class="pins" id="pins"></div>';
  canvas = $('page');
  const pdfjs = await import('/viewer/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/viewer/pdfjs/pdf.worker.min.mjs';
  pdf = await pdfjs.getDocument({ url: D.src }).promise;
  state.count = pdf.numPages;
  const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
  state.ratio = first.width / first.height;
  state.index = Math.min(state.index, state.count - 1);
  render(false);
  layout();
  // The page count is only known now; tell a presenter view that is waiting for it.
  window.Collab.announce({ type: 'pv:at', item: String(state.index + 1), count: state.count });
}

let renderTask = null;
async function renderPage() {
  if (!pdf) return;
  const page = await pdf.getPage(state.index + 1);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = box.clientWidth;
  const viewport = page.getViewport({ scale: (cssW / page.getViewport({ scale: 1 }).width) * dpr });
  renderTask?.cancel();
  const off = document.createElement('canvas');
  off.width = viewport.width;
  off.height = viewport.height;
  renderTask = page.render({ canvas: off, canvasContext: off.getContext('2d'), viewport });
  try {
    await renderTask.promise;
  } catch {
    return; // cancelled by a newer render
  }
  canvas.width = off.width;
  canvas.height = off.height;
  canvas.getContext('2d').drawImage(off, 0, 0);
}

async function pdfThumb(cnv, i, width) {
  const page = await pdf.getPage(i + 1);
  const vp = page.getViewport({ scale: (width / page.getViewport({ scale: 1 }).width) * Math.min(window.devicePixelRatio || 1, 2) });
  cnv.width = vp.width;
  cnv.height = vp.height;
  await page.render({ canvas: cnv, canvasContext: cnv.getContext('2d'), viewport: vp }).promise;
}

// ---------- navigation ----------

function go(index) {
  index = Math.min(Math.max(index, 0), state.count - 1);
  state.grid = false;
  if (isDeck) deckGo(index);
  state.index = index;
  render();
}

function step(dir) {
  if (state.grid) return;
  if (isDeck) return deckStep(dir); // the deck reports the new slide through its hash
  go(state.index + dir);
}

// ---------- render ----------

function render(draw = true) {
  document.body.dataset.bg = state.bg;
  document.body.classList.toggle('panel-open', state.panel);
  $('present').hidden = state.grid;
  $('grid').hidden = !state.grid;
  document.querySelector('[data-act="grid"]').classList.toggle('on', state.grid);
  document.querySelector('[data-act="notes"]')?.classList.toggle('on', state.notes);
  $('num').textContent = state.grid ? '' : String(state.index + 1);
  $('scr').textContent = state.grid ? t(isDeck ? 'allSlidesN' : 'allPagesN', { n: state.count }) : label(state.index);
  $('count').textContent = `${state.index + 1} / ${state.count || '…'}`;
  document.title = `${state.grid ? '' : `${label(state.index)} · `}${D.title} · ${D.brand.name}`;

  const notes = D.slides[state.index]?.notes;
  $('notesPanel').hidden = !state.notes;
  $('notesPanel').innerHTML = `<div class="nh">${esc(T.speakerNotes)}</div><p>${notes ? esc(notes) : `<span class="muted">${esc(T.noNotes)}</span>`}</p>`;

  renderNav();
  if (state.grid) renderGrid();
  else {
    layout();
    if (draw && pdf) renderPage();
  }
  window.Collab.setItem(state.grid ? null : String(state.index + 1));
  window.Collab.refresh();
  const url = `${D.root}/${state.index + 1}${new URLSearchParams(location.search).get('v') ? `?v=${new URLSearchParams(location.search).get('v')}` : ''}`;
  if (location.pathname + location.search !== url) history.replaceState(null, '', url);
}

function renderNav() {
  const nav = $('nav');
  if (nav.childElementCount !== state.count) {
    nav.innerHTML = Array.from(
      { length: state.count },
      (_, i) => `<a href="${D.root}/${i + 1}" data-i="${i}"><b>${i + 1}</b><span>${esc(label(i))}</span></a>`,
    ).join('');
  }
  nav.querySelectorAll('a').forEach((a) => a.classList.toggle('on', Number(a.dataset.i) === state.index && !state.grid));
  nav.querySelector('a.on')?.scrollIntoView({ block: 'nearest' });
}

$('nav').addEventListener('click', (e) => {
  const a = e.target.closest('a[data-i]');
  if (!a) return;
  e.preventDefault();
  if (isSmall()) state.panel = false;
  go(Number(a.dataset.i));
});

// ---------- grid ----------

const queue = [];
let loading = 0;
const pump = () => {
  while (loading < 3 && queue.length) {
    const job = queue.shift();
    loading++;
    job()
      .catch(() => {})
      .finally(() => {
        loading--;
        pump();
      });
  }
};

function renderGrid() {
  const TW = isSmall() ? Math.floor(($('grid').clientWidth - 44) / 2) : 280;
  const TH = Math.round(TW / state.ratio);
  $('grid').innerHTML = `<div class="gh"><h2>${esc(D.title)}</h2><span>${esc(t(isDeck ? 'allSlidesN' : 'allPagesN', { n: state.count }))}</span></div><div class="cards">${Array.from(
    { length: state.count },
    (_, i) => `<a class="card${i === state.index ? ' cur' : ''}" href="${D.root}/${i + 1}" data-i="${i}"><div class="th" style="width:${TW}px;height:${TH}px" data-i="${i}"></div><span><b>${i + 1}</b> ${esc(label(i))}</span></a>`,
  ).join('')}</div>`;
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        const th = e.target;
        const i = Number(th.dataset.i);
        queue.push(() => (isDeck ? deckThumb(th, i, TW) : pdfThumbInto(th, i, TW)));
      }
      pump();
    },
    { root: stage, rootMargin: '200px' },
  );
  $('grid').querySelectorAll('.th').forEach((th) => io.observe(th));
}

function deckThumb(th, i, width) {
  return new Promise((resolve) => {
    const f = document.createElement('iframe');
    f.tabIndex = -1;
    f.setAttribute('aria-hidden', 'true');
    f.style.cssText = `width:${D.w}px;height:${D.h}px;transform:scale(${width / D.w});left:0`;
    f.addEventListener('load', () => {
      hideDeckChrome(f.contentDocument);
      setTimeout(() => {
        th.classList.add('ready');
        resolve();
      }, 400);
    });
    setTimeout(resolve, 6000);
    f.src = `${D.src}#${i + 1}`;
    th.appendChild(f);
  });
}

async function pdfThumbInto(th, i, width) {
  const c = document.createElement('canvas');
  th.appendChild(c);
  await pdfThumb(c, i, width);
  th.classList.add('ready');
}

$('grid').addEventListener('click', (e) => {
  const c = e.target.closest('a.card');
  if (!c) return;
  e.preventDefault();
  go(Number(c.dataset.i));
});

// ---------- menu, keys ----------

const menu = $('menu');
function openMenu(anchor) {
  if (!menu.hidden) return (menu.hidden = true);
  menu.innerHTML = `<div class="mh">${esc(T.background)}</div><div class="sw">${['dark', 'gray', 'light']
    .map((b) => `<button data-bg="${b}" class="b-${b}${state.bg === b ? ' on' : ''}" title="${b}"></button>`)
    .join('')}</div><div class="sep"></div>
<button class="mi" data-act="copy"><span class="ck"></span><span>${icon('link')} ${esc(T.copyLink)}</span></button>
${D.versions.length > 1 ? `<button class="mi" data-act="compare"><span class="ck"></span><span>${esc(T.compareVersions)}</span></button>` : ''}
<div class="keys">${[
    ['←  →', T['k.prevNextSlide']],
    ['G', T['k.grid']],
    ['L', T['k.list']],
    ...(hasNotes ? [['N', T['k.notes']]] : []),
    ['F', T['k.full']],
  ]
    .map(([k, v]) => `<div><kbd>${k}</kbd><span>${esc(v)}</span></div>`)
    .join('')}</div>
<div class="ver">${esc(t('version', { v: D.version, n: state.count }).replace(/ ·.*/, ''))}</div>`;
  menu.hidden = false;
  menu.className = 'menu';
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${r.bottom + 6}px`;
}

function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 1600);
}

function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.();
}

document.addEventListener('click', (e) => {
  const m = e.target.closest('[data-menu]');
  if (m) return openMenu(m);
  const b = e.target.closest('[data-act],button[data-bg]');
  if (!e.target.closest('#menu') && !b) menu.hidden = true;
  if (!b) return;
  if (b.dataset.bg) {
    state.bg = b.dataset.bg;
    try {
      localStorage.setItem('pv:prefs', JSON.stringify({ ...prefs, bg: state.bg }));
    } catch {}
    document.body.dataset.bg = state.bg;
    menu.hidden = true;
    return;
  }
  switch (b.dataset.act) {
    case 'panel':
      state.panel = !state.panel;
      document.body.classList.toggle('panel-open', state.panel);
      break;
    case 'grid':
      state.grid = !state.grid;
      render();
      break;
    case 'notes':
      state.notes = !state.notes;
      render(false);
      break;
    case 'prev':
      step(-1);
      break;
    case 'next':
      step(1);
      break;
    case 'restart':
      go(0);
      break;
    case 'full':
      toggleFull();
      break;
    case 'compare':
      location.href = `${D.root}/compare?b=${D.version}`;
      break;
    case 'copy':
      navigator.clipboard?.writeText(location.href);
      menu.hidden = true;
      toast(T.copied);
      break;
  }
});

let idle;
const wake = () => {
  document.body.classList.remove('idle');
  clearTimeout(idle);
  if (document.fullscreenElement) idle = setTimeout(() => document.body.classList.add('idle'), 2200);
};
document.addEventListener('mousemove', wake);
document.addEventListener('fullscreenchange', () => {
  document.body.classList.toggle('fs', !!document.fullscreenElement);
  wake();
});

function onKey(e) {
  const k = e.key;
  if (k === 'Escape') {
    if (!menu.hidden) menu.hidden = true;
    else if (state.grid) {
      state.grid = false;
      render();
    } else if (state.panel) {
      state.panel = false;
      document.body.classList.remove('panel-open');
    }
    return;
  }
  if (k === 'ArrowRight' || k === 'PageDown' || k === ' ') step(1);
  else if (k === 'ArrowLeft' || k === 'PageUp') step(-1);
  else if (k === 'Home') go(0);
  else if (k === 'End') go(state.count - 1);
  else if (k === 'g') {
    state.grid = !state.grid;
    render();
  } else if (k === 'l') {
    state.panel = !state.panel;
    document.body.classList.toggle('panel-open', state.panel);
  } else if (k === 'n' && hasNotes) {
    state.notes = !state.notes;
    render(false);
  } else if (k === 'f') toggleFull();
  else return;
  e.preventDefault();
}
document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest('input, textarea')) return;
  onKey(e);
});

// ---------- start ----------

state.index = Math.max(0, (D.start || 1) - 1);
if (isDeck) {
  state.index = Math.min(state.index, state.count - 1);
  setupDeck();
  render(false);
} else {
  render(false);
  setupPdf().catch((err) => {
    console.error(err);
    box.innerHTML = `<p class="muted" style="padding:20px">PDF: ${esc(err.message)}</p>`;
  });
}

window.Collab.start({
  pins() {
    const el = document.getElementById('pins');
    if (!el || state.grid) return null;
    return {
      el,
      // x and y as shares of the slide, so pins stay put at any size.
      toPos(e) {
        const r = el.getBoundingClientRect();
        return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
      },
      place: (x, y) => ({ left: x * el.offsetWidth, top: y * el.offsetHeight }),
    };
  },
  go(msg) {
    const n = Number(msg.n ?? msg.item);
    if (n >= 1) go(n - 1);
  },
  step,
  itemLabel: (n) => label(Number(n) - 1),
  count: () => state.count,
  toast,
});
