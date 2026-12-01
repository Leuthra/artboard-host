(() => {
  const D = window.VIEWER;
  const app = document.getElementById('app');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const enc = (file) => file.split('/').map(encodeURIComponent).join('/');
  const PHONE_MAX = 768; // artboards narrower than this are phone screens
  // Same breakpoints as the media queries in viewer.css.
  const isSmall = () => matchMedia('(max-width: 700px)').matches;
  const panelOverlays = () => matchMedia('(max-width: 900px)').matches;
  const T = D.t || {};
  const t = (key, vars = {}) => Object.entries(vars).reduce((str, [k, v]) => str.replaceAll(`{${k}}`, v), T[key] ?? key);

  // ---------- devices ----------

  const DEVICES = {
    auto: { name: T.auto, group: '' },
    none: { name: T.noFrame, group: '' },
    iphone16pm: { name: 'iPhone 16 Pro Max', group: T.phones, kind: 'iphone', w: 440, h: 956 },
    iphone15p: { name: 'iPhone 15 Pro', group: T.phones, kind: 'iphone', w: 393, h: 852 },
    iphone13m: { name: 'iPhone 13 mini', group: T.phones, kind: 'iphone-notch', w: 375, h: 812 },
    iphonese: { name: 'iPhone SE', group: T.phones, kind: 'iphone-se', w: 375, h: 667 },
    pixel8: { name: 'Google Pixel 8', group: T.phones, kind: 'android', w: 412, h: 915 },
    galaxys24: { name: 'Samsung Galaxy S24', group: T.phones, kind: 'android', w: 360, h: 780 },
    ipadmini: { name: 'iPad mini', group: T.tablets, kind: 'tablet', w: 744, h: 1133 },
    ipadair: { name: 'iPad Air 11"', group: T.tablets, kind: 'tablet', w: 820, h: 1180 },
    ipadpro: { name: 'iPad Pro 13"', group: T.tablets, kind: 'tablet', w: 1032, h: 1376 },
    macbookair: { name: 'MacBook Air 13"', group: T.desktops, kind: 'laptop', w: 1440, h: 900 },
    macbookpro: { name: 'MacBook Pro 16"', group: T.desktops, kind: 'laptop', w: 1728, h: 1117 },
    browser: { name: T.browserWindow, group: T.desktops, kind: 'browser', w: 1440, h: 900 },
    desktop: { name: 'Monitor 1920 × 1080', group: T.desktops, kind: 'monitor', w: 1920, h: 1080 },
  };
  const ROTATABLE = new Set(['iphone', 'iphone-notch', 'iphone-se', 'android', 'tablet']);
  // Status bar height per device kind (portrait). Designs from Claude Design have no status bar of their own.
  const SBAR = { iphone: 54, 'iphone-notch': 47, 'iphone-se': 20, android: 36 };
  const SB_ICONS = `<svg viewBox="0 0 66 12" class="sic"><g fill="currentColor"><rect x="0" y="7.5" width="3" height="4" rx="1"/><rect x="4.5" y="5.5" width="3" height="6" rx="1"/><rect x="9" y="3" width="3" height="8.5" rx="1"/><rect x="13.5" y="0.5" width="3" height="11" rx="1"/><path d="M27.5 2.6a9 9 0 0 1 6.3 2.5l1.2-1.2a10.7 10.7 0 0 0-15 0l1.2 1.2a9 9 0 0 1 6.3-2.5Zm0 3.3a5.7 5.7 0 0 1 4 1.6l1.2-1.2a7.4 7.4 0 0 0-10.4 0l1.2 1.2a5.7 5.7 0 0 1 4-1.6Zm0 3.3c.6 0 1.2.2 1.6.6l-1.6 1.7-1.6-1.7c.4-.4 1-.6 1.6-.6Z"/><rect x="40.5" y="0.75" width="22" height="10.5" rx="3" fill="none" stroke="currentColor" stroke-opacity=".4"/><rect x="42.3" y="2.5" width="18.4" height="7" rx="1.6"/><path d="M64 4.2v3.6a1.9 1.9 0 0 0 0-3.6Z" fill-opacity=".45"/></g></svg>`;

  // ---------- data ----------

  const screens = D.screens;
  const byFile = new Map(screens.map((s) => [s.file, s]));
  const tabs = D.tabs.filter((t) => screens.some((s) => s.tab === t.id));
  const tabName = new Map(tabs.map((t) => [t.id, t.name]));
  const inTab = (tab) => screens.filter((s) => s.tab === tab);
  const tabSlug = new Map(tabs.map((t) => [t.id, t.slug]));
  const keepQuery = () => {
    const q = new URLSearchParams();
    for (const k of ['v', 'd']) if (params.get(k)) q.set(k, params.get(k));
    return q.size ? `?${q}` : '';
  };
  const screenUrl = (s) => `${D.root}/${tabSlug.get(s.tab)}/${s.slug}${keepQuery()}`;
  const tabUrl = (id) => `${D.root}/${tabSlug.get(id)}${keepQuery()}`;
  const stem = (f) => f.replace(/(\.dc)?\.html?$/i, '');

  // "Main" / "MainDark" / "MainBlue". A suffix counts as a variant only when it is used for at least 3 screens
  // that mostly live in another tab than their base, so "Settings" / "SettingsView" is not mistaken for a variant.
  const variantsOf = (() => {
    const stems = new Map(screens.map((s) => [stem(s.file), s]));
    const pairs = new Map();
    for (const s of screens) {
      const m = stem(s.file).match(/^(.+?)([A-Z][a-z]+)$/);
      if (!m || !stems.has(m[1])) continue;
      if (!pairs.has(m[2])) pairs.set(m[2], []);
      pairs.get(m[2]).push([stems.get(m[1]), s]);
    }
    const map = new Map();
    for (const [suffix, list] of pairs) {
      if (list.length < 3 || list.filter(([b, v]) => b.tab !== v.tab).length / list.length < 0.5) continue;
      for (const [b, v] of list) {
        if (!map.has(b.file)) map.set(b.file, []);
        map.get(b.file).push({ label: suffix, file: v.file });
      }
    }
    const result = new Map();
    for (const [base, vars] of map) {
      const all = [{ label: vars.some((v) => v.label === 'Dark') ? 'Light' : 'Default', file: base }, ...vars];
      for (const v of all) result.set(v.file, all);
    }
    return (file) => result.get(file) || null;
  })();

  // ---------- state ----------

  const params = new URLSearchParams(location.search);
  const prefs = (() => {
    try {
      return JSON.parse(localStorage.getItem('pv:prefs') || '{}');
    } catch {
      return {};
    }
  })();
  const entry = D.entry && byFile.has(D.entry) ? D.entry : screens[0]?.file;
  const state = {
    file: byFile.has(D.initial.file) ? D.initial.file : entry,
    grid: !!D.initial.tab,
    device: DEVICES[params.get('d')] ? params.get('d') : DEVICES[prefs.device] ? prefs.device : 'auto',
    landscape: !!prefs.landscape,
    zoom: ['fit', 'width', '100'].includes(prefs.zoom) ? prefs.zoom : 'fit',
    hints: prefs.hints !== false,
    bg: ['dark', 'gray', 'light'].includes(prefs.bg) ? prefs.bg : 'dark',
    panel: false,
    query: '',
  };
  state.tab = (D.initial.tab && tabName.has(D.initial.tab) && D.initial.tab) || byFile.get(state.file)?.tab || tabs[0]?.id;
  const savePrefs = () => {
    try {
      localStorage.setItem('pv:prefs', JSON.stringify({ device: state.device, landscape: state.landscape, zoom: state.zoom, hints: state.hints, bg: state.bg }));
    } catch {}
  };

  function syncUrl() {
    const s = byFile.get(state.file);
    const url = state.grid || !s ? tabUrl(state.tab) : screenUrl(s);
    if (location.pathname + location.search !== url) history.replaceState(null, '', url);
  }

  // ---------- icons ----------

  const I = {
    panel: '<path d="M3 4h14v12H3zM8 4v12"/>',
    chev: '<path d="m6 8 4 4 4-4"/>',
    left: '<path d="m12 5-5 5 5 5"/>',
    right: '<path d="m8 5 5 5-5 5"/>',
    restart: '<path d="M4 10a6 6 0 1 0 2-4.5M4 4v3h3"/>',
    grid: '<path d="M4 4h5v5H4zM11 4h5v5h-5zM4 11h5v5H4zM11 11h5v5h-5z"/>',
    full: '<path d="M4 8V4h4M16 8V4h-4M4 12v4h4M16 12v4h-4"/>',
    more: '<circle cx="5" cy="10" r="1.3"/><circle cx="10" cy="10" r="1.3"/><circle cx="15" cy="10" r="1.3"/>',
    phone: '<rect x="6" y="2.5" width="8" height="15" rx="2"/><path d="M9 15h2"/>',
    tablet: '<rect x="4" y="2.5" width="12" height="15" rx="2"/><path d="M9 15h2"/>',
    desktop: '<rect x="2.5" y="3.5" width="15" height="10" rx="1.5"/><path d="M7.5 17h5M10 13.5V17"/>',
    rotate: '<path d="M4 9a6 6 0 0 1 11-2.5M16 4v3h-3M16 11a6 6 0 0 1-11 2.5M4 16v-3h3"/>',
    check: '<path d="m5 10 3 3 7-7"/>',
    link: '<path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.8.8M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.8-.8"/>',
    close: '<path d="m5 5 10 10M15 5 5 15"/>',
    search: '<circle cx="9" cy="9" r="5"/><path d="m13 13 4 4"/>',
  };
  const icon = (n) => `<svg viewBox="0 0 20 20" aria-hidden="true">${I[n]}</svg>`;

  // ---------- layout ----------

  const brand = D.brand.logo ? `<img src="${esc(D.brand.logo)}" alt="${esc(D.brand.name)}">` : `<span class="dot" title="${esc(D.brand.name)}"></span>`;
  app.innerHTML = `
<header class="bar" id="bar">
  <div class="l">
    <button class="ib" data-act="panel" title="${esc(T.screenList)}">${icon('panel')}</button>
    ${D.brand.home ? `<a class="brand" href="${esc(D.brand.home)}" target="_blank" rel="noopener">${brand}</a>` : `<span class="brand">${brand}</span>`}
    <span class="ttl">${esc(D.title)}</span>
  </div>
  <div class="c">
    <button class="dd" data-menu="tabs" id="tabBtn"><span id="tabLabel"></span>${icon('chev')}</button>
    <span class="scr" id="scrLabel"></span>
  </div>
  <div class="r">
    <button class="dd" data-menu="device" id="devBtn"><span id="devIcon">${icon('phone')}</span><span id="devLabel"></span>${icon('chev')}</button>
    ${window.Collab.buttons()}
    <button class="ib" data-menu="options" title="${esc(T.options)}">${icon('more')}</button>
    <button class="ib" data-act="grid" title="${esc(T.allScreens)}">${icon('grid')}</button>
    <button class="ib hide-s" data-act="full" title="${esc(T.fullscreen)}">${icon('full')}</button>
  </div>
</header>
<aside class="side" id="side">
  <div class="sh"><span>${esc(T.screens)}</span><button class="ib" data-act="panel" title="${esc(T.close)}">${icon('close')}</button></div>
  <label class="search">${icon('search')}<input id="q" type="search" placeholder="${esc(T.searchScreens)}" autocomplete="off"></label>
  <nav id="nav"></nav>
</aside>
<main class="stage" id="stage">
  <div class="present" id="present"><div class="holder" id="holder"></div></div>
  <div class="grid" id="grid" hidden></div>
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
  const stage = $('stage');
  const holder = $('holder');
  let iframe = null;
  let loadedFile = null;

  // ---------- device frame ----------

  const QUICK = [
    ['iphone15p', 'phone', 'mobile'],
    ['ipadair', 'tablet', 'tablet'],
    ['browser', 'desktop', 'desktop'],
  ];
  function deviceIcon() {
    const d = DEVICES[state.device];
    if (!d?.kind) {
      const s = byFile.get(state.file);
      return s && s.w < PHONE_MAX ? 'phone' : 'desktop';
    }
    return d.kind === 'tablet' ? 'tablet' : ['laptop', 'browser', 'monitor'].includes(d.kind) ? 'desktop' : 'phone';
  }

  function deviceFor(s) {
    const phoneArt = s.w < PHONE_MAX;
    const small = isSmall();
    let id = state.device;
    if (small && DEVICES[id]?.w) {
      // Phone-sized viewer: use the device's screen size, but skip the frame to save space.
      const d = DEVICES[id];
      const land = state.landscape && ROTATABLE.has(d.kind);
      const vw = land ? d.h : d.w;
      return { id, kind: 'none', vw, vh: vw < PHONE_MAX ? (land ? d.w : d.h) : null };
    }
    if (small) id = 'none';
    if (id === 'auto') id = phoneArt ? '_autophone' : '_autobrowser';
    if (id === '_autophone') return { id, kind: 'iphone', vw: s.w, vh: s.h + SBAR.iphone };
    if (id === '_autobrowser') return { id, kind: 'browser', vw: s.w, vh: 900 };
    if (id === 'none') return { id, kind: 'none', vw: s.w, vh: phoneArt ? s.h : null };
    const d = DEVICES[id];
    const land = state.landscape && ROTATABLE.has(d.kind);
    return { id, kind: d.kind, vw: land ? d.h : d.w, vh: land ? d.w : d.h, land };
  }

  let builtKey = '';
  function buildFrame() {
    const s = byFile.get(state.file);
    if (!s) return;
    const dev = deviceFor(s);
    const key = `${dev.kind}|${dev.land ? 1 : 0}`;
    if (key !== builtKey) {
      builtKey = key;
      const host = `${location.host}${location.pathname}`;
      holder.innerHTML = `<div class="dev k-${dev.kind}${dev.land ? ' land' : ''}" id="dev">
  ${dev.kind === 'browser' ? `<div class="chrome"><span class="tl"><i></i><i></i><i></i></span><span class="addr">${esc(host)}</span><span></span></div>` : ''}
  <div class="body"><div class="screen" id="screenBox">${SBAR[dev.kind] && !dev.land ? `<div class="sbar k${SBAR[dev.kind]}"><span class="time">9:41</span>${SB_ICONS}</div>` : ''}<iframe id="screen" title="Prototype"></iframe><div class="pins" id="pins"></div>${
    dev.kind === 'iphone' || dev.kind === 'iphone-notch' ? '<span class="hind"></span>' : ''
  }${
    dev.kind === 'iphone' ? '<span class="island"></span>' : dev.kind === 'iphone-notch' ? '<span class="notch"></span>' : dev.kind === 'android' ? '<span class="punch"></span>' : dev.kind === 'laptop' ? '<span class="cam"></span>' : ''
  }</div>${dev.kind === 'iphone-se' ? '<span class="home"></span>' : ''}</div>
  ${dev.kind === 'laptop' ? '<div class="base"></div>' : ''}
  ${dev.kind === 'monitor' ? '<div class="stand"></div>' : ''}
</div>`;
      iframe = $('screen');
      iframe.addEventListener('load', onFrameLoad);
      loadedFile = null;
    }
    if (loadedFile !== s.file) {
      loadedFile = s.file;
      iframe.src = D.base + enc(s.file);
    }
    layoutFrame();
  }

  function layoutFrame() {
    const s = byFile.get(state.file);
    const dev = $('dev');
    if (!s || !dev || state.grid) return;
    const d = deviceFor(s);
    const box = $('screenBox');
    // The padding of .present (set in viewer.css) leaves room around the frame and for the pill.
    const pad = getComputedStyle($('present'));
    const availW = stage.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight);
    const availH = stage.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
    dev.style.transform = 'none';

    let vh = d.vh;
    if (vh === null) {
      // No frame, desktop artboard: fill the height, page scrolls inside.
      const sc = state.zoom === '100' ? 1 : Math.min(1, availW / d.vw);
      vh = Math.max(availH / sc, 300);
    }
    box.style.width = `${d.vw}px`;
    box.style.height = `${vh}px`;
    const W = dev.offsetWidth;
    const H = dev.offsetHeight;
    let scale = 1;
    if (state.zoom === 'fit') scale = Math.min(1, availW / W, availH / H);
    else if (state.zoom === 'width') scale = Math.min(1, availW / W);
    if (d.vh === null && state.zoom !== '100') scale = Math.min(1, availW / W);
    dev.style.transform = scale === 1 ? '' : `scale(${scale})`;
    holder.style.width = `${W * scale}px`;
    holder.style.height = `${H * scale}px`;
    $('present').classList.toggle('overflow', W * scale > availW + 1 || H * scale > availH + pad + 1);
    const pins = $('pins');
    if (pins) {
      pins.style.top = `${iframe.offsetTop}px`;
      pins.style.height = `${iframe.offsetHeight}px`;
    }
    window.Collab.refresh();
  }
  new ResizeObserver(() => !state.grid && buildFrame()).observe(stage);

  // ---------- following clicks inside the prototype ----------

  const HINT_CSS = `.__pv-hint{outline:2px solid rgba(13,153,255,.95)!important;outline-offset:1px!important;box-shadow:0 0 0 1px rgba(13,153,255,.4)!important;background-color:rgba(13,153,255,.14)!important;transition:outline-color .3s,background-color .3s!important}`;

  function onFrameLoad() {
    let doc;
    try {
      doc = iframe.contentDocument;
      const path = decodeURIComponent(iframe.contentWindow.location.pathname);
      const prefix = decodeURIComponent(D.base);
      if (path.startsWith(prefix)) {
        const file = path.slice(prefix.length);
        loadedFile = file;
        if (byFile.has(file) && file !== state.file) go(file, true);
        else if (!byFile.has(file)) $('scrLabel').textContent = doc.title || file;
      }
    } catch {
      return;
    }
    doc.defaultView.addEventListener('scroll', () => window.Collab.refresh(), { passive: true });
    // The design runtime renders after "load", so sample the colour again once it has drawn.
    for (const t of [0, 300, 900, 2000]) setTimeout(() => iframe?.contentDocument === doc && tintStatusBar(doc), t);
    // Hotspot hints: clicking somewhere that does nothing flashes everything that can be clicked.
    doc.addEventListener(
      'click',
      (e) => {
        if (!state.hints || isClickable(doc, e.target)) return;
        flashHotspots(doc);
      },
      true,
    );
    doc.addEventListener('keydown', (e) => {
      // Let the viewer shortcuts work while focus is inside the prototype (unless typing).
      if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      if (['ArrowLeft', 'ArrowRight', 'g', 'l', 'r', 'f', 'd', 'Escape'].includes(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) onKey(e);
    });
  }

  function tintStatusBar(doc) {
    const box = $('screenBox');
    if (!box) return;
    const win = doc.defaultView;
    const parse = (c) => (c.match(/[\d.]+/g) || []).map(Number);
    let color = null;
    let el = doc.elementFromPoint(Math.min(40, win.innerWidth / 2), 2);
    for (; el; el = el.parentElement) {
      const [r, g, b, a = 1] = parse(win.getComputedStyle(el).backgroundColor);
      if (r !== undefined && a > 0.5) {
        color = [r, g, b];
        break;
      }
    }
    color = color || [255, 255, 255];
    const lum = (0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]) / 255;
    box.style.setProperty('--sb-bg', `rgb(${color.join(',')})`);
    box.style.setProperty('--sb-fg', lum > 0.55 ? '#000' : '#fff');
  }

  function isClickable(doc, el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.matches('a[href],button,input,select,textarea,label,summary,[role=button],[onclick]')) return true;
      if (doc.defaultView.getComputedStyle(n).cursor === 'pointer') return true;
    }
    return false;
  }

  let flashTimer;
  function flashHotspots(doc) {
    if (!doc.getElementById('__pv-hint-css')) {
      const st = doc.createElement('style');
      st.id = '__pv-hint-css';
      st.textContent = HINT_CSS;
      doc.head.appendChild(st);
    }
    const win = doc.defaultView;
    const hits = [];
    for (const el of doc.body.querySelectorAll('*')) {
      const clickable = el.matches('a[href],button,select,summary,[role=button],[onclick]') || win.getComputedStyle(el).cursor === 'pointer';
      if (!clickable) continue;
      const parent = el.parentElement;
      if (parent && (parent.matches('a[href],button') || win.getComputedStyle(parent).cursor === 'pointer')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > win.innerHeight) continue;
      hits.push(el);
    }
    clearTimeout(flashTimer);
    doc.querySelectorAll('.__pv-hint').forEach((n) => n.classList.remove('__pv-hint'));
    hits.forEach((el) => el.classList.add('__pv-hint'));
    flashTimer = setTimeout(() => hits.forEach((el) => el.classList.remove('__pv-hint')), 650);
  }

  // ---------- navigation ----------

  function go(file, fromFrame = false) {
    const s = byFile.get(file);
    if (!s) return;
    state.file = file;
    state.tab = s.tab;
    state.grid = false;
    if (fromFrame) loadedFile = file;
    render();
  }

  /** Back to the first screen, reloading it even when it is already shown. */
  function restart() {
    loadedFile = null;
    go(entry);
  }

  function step(dir) {
    if (state.grid) {
      const i = tabs.findIndex((t) => t.id === state.tab);
      state.tab = tabs[(i + dir + tabs.length) % tabs.length].id;
      return render();
    }
    const list = inTab(state.tab);
    const i = list.findIndex((s) => s.file === state.file);
    if (list[i + dir]) return go(list[i + dir].file);
    const nt = tabs[tabs.findIndex((t) => t.id === state.tab) + dir];
    if (nt) {
      const l = inTab(nt.id);
      go((dir > 0 ? l[0] : l[l.length - 1]).file);
    }
  }

  // ---------- render ----------

  function render() {
    const s = byFile.get(state.file);
    document.body.dataset.bg = state.bg;
    document.body.classList.toggle('panel-open', state.panel);
    $('present').hidden = state.grid;
    $('grid').hidden = !state.grid;
    document.querySelector('[data-act="grid"]').classList.toggle('on', state.grid);

    $('tabLabel').textContent = tabName.get(state.grid ? state.tab : s?.tab) ?? '';
    $('scrLabel').textContent = state.grid ? '' : s?.title ?? '';
    $('devLabel').textContent = DEVICES[state.device].name;
    $('devIcon').innerHTML = icon(deviceIcon());

    const list = inTab(state.grid ? state.tab : s?.tab);
    const idx = state.grid ? tabs.findIndex((t) => t.id === state.tab) : list.findIndex((x) => x.file === state.file);
    $('count').textContent = state.grid ? t('tabOf', { i: idx + 1, n: tabs.length }) : `${idx + 1} / ${list.length}`;
    document.title = `${!state.grid && s ? `${s.title} · ` : ''}${D.title} · ${D.brand.name}`;

    renderNav();
    if (state.grid) renderGrid();
    else buildFrame();
    syncUrl();
    window.Collab.setItem(state.grid ? null : state.file);
  }

  function renderNav() {
    const q = state.query.trim().toLowerCase();
    const cur = byFile.get(state.file);
    $('nav').innerHTML = tabs
      .map((t) => {
        const items = inTab(t.id).filter((s) => !q || s.title.toLowerCase().includes(q));
        if (!items.length) return '';
        const open = q || t.id === (state.grid ? state.tab : cur?.tab);
        return `<details${open ? ' open' : ''}><summary><span>${esc(t.name)}</span><em>${items.length}</em></summary><ul>${items
          .map((s) => `<li><a href="${esc(screenUrl(s))}" data-file="${esc(s.file)}"${!state.grid && s.file === state.file ? ' class="on"' : ''}>${esc(s.title)}</a></li>`)
          .join('')}</ul></details>`;
      })
      .join('');
    $('nav').querySelector('a.on')?.scrollIntoView({ block: 'nearest' });
  }

  $('nav').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-file]');
    if (!a) return;
    e.preventDefault();
    if (panelOverlays()) state.panel = false;
    go(a.dataset.file);
  });
  $('q').addEventListener('input', (e) => {
    state.query = e.target.value;
    renderNav();
  });

  // ---------- grid ----------

  const thumbQueue = [];
  let loading = 0;
  const pump = () => {
    while (loading < 4 && thumbQueue.length) {
      const f = thumbQueue.shift();
      if (!f.isConnected || f.src) continue;
      loading++;
      let done = false;
      const fin = () => {
        if (done) return;
        done = true;
        loading--;
        f.parentElement?.classList.add('ready');
        pump();
      };
      f.addEventListener('load', () => setTimeout(fin, 120), { once: true });
      setTimeout(fin, 8000);
      f.src = f.dataset.src;
    }
  };
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        thumbQueue.push(e.target.querySelector('iframe'));
      }
      pump();
    },
    { root: stage, rootMargin: '300px' },
  );

  function renderGrid() {
    const list = inTab(state.tab);
    // Two columns on phones, fixed-size cards elsewhere.
    const TW = isSmall() ? Math.floor(($('grid').clientWidth - 44) / 2) : 240;
    const TH = Math.round(TW * 0.7);
    $('grid').innerHTML = `<div class="gh"><h2>${esc(tabName.get(state.tab))}</h2><span>${esc(t('screenCount', { n: list.length }))}</span></div><div class="cards">${list
      .map((s) => {
        const sc = Math.min(TW / s.w, TH / Math.min(s.h, s.w * 1.2));
        return `<a class="card" href="${esc(screenUrl(s))}" data-file="${esc(s.file)}"><div class="th" style="width:${TW}px;height:${TH}px"><iframe tabindex="-1" aria-hidden="true" data-src="${esc(D.base + enc(s.file))}" style="width:${s.w}px;height:${s.h}px;transform:scale(${sc});left:${Math.max(0, (TW - s.w * sc) / 2)}px"></iframe></div><span>${esc(s.title)}</span></a>`;
      })
      .join('')}</div>`;
    $('grid').querySelectorAll('.card').forEach((c) => io.observe(c));
  }
  $('grid').addEventListener('click', (e) => {
    const c = e.target.closest('a.card');
    if (!c) return;
    e.preventDefault();
    go(c.dataset.file);
  });

  // ---------- menus ----------

  const menu = $('menu');
  let menuFor = null;
  const item = (attrs, label, on, extra = '') => `<button class="mi${on ? ' on' : ''}" ${attrs}><span class="ck">${on ? icon('check') : ''}</span><span>${label}</span>${extra}</button>`;

  function openMenu(name, anchor) {
    if (menuFor === name) return closeMenu();
    menuFor = name;
    const s = byFile.get(state.file);
    let html = '';
    if (name === 'tabs') {
      html = tabs.map((t) => item(`data-tab="${esc(t.id)}"`, esc(t.name), t.id === (state.grid ? state.tab : s?.tab), `<em>${inTab(t.id).length}</em>`)).join('');
    } else if (name === 'device') {
      html += `<div class="quick">${QUICK.map(([id, ic, label]) => `<button data-device="${id}"${state.device === id ? ' class="on"' : ''}>${icon(ic)}<span>${esc(T[label])}</span></button>`).join('')}</div><div class="sep"></div>`;
      let group = null;
      for (const [id, d] of Object.entries(DEVICES)) {
        if (d.group !== group) {
          group = d.group;
          html += group ? `<div class="mh">${group}</div>` : '';
        }
        const size = d.w ? `<em>${d.w}×${d.h}</em>` : id === 'auto' ? `<em>${esc(T.autoHint)}</em>` : '';
        html += item(`data-device="${id}"`, d.name, state.device === id, size);
      }
      const rot = state.device !== 'auto' && state.device !== 'none' && ROTATABLE.has(DEVICES[state.device].kind);
      html += `<div class="sep"></div>${item(`data-act="rotate"${rot ? '' : ' disabled'}`, `${icon('rotate')} ${esc(T.rotate)}`, state.landscape && rot)}`;
    } else if (name === 'options') {
      const vars = s && !state.grid ? variantsOf(s.file) : null;
      html += `<div class="mh">${esc(T.zoom)}</div>${item('data-zoom="fit"', esc(T.fit), state.zoom === 'fit')}${item('data-zoom="width"', esc(T.fitWidth), state.zoom === 'width')}${item('data-zoom="100"', esc(T.actual), state.zoom === '100')}`;
      if (vars) html += `<div class="mh">${esc(T.theme)}</div>${vars.map((v) => item(`data-variant="${esc(v.file)}"`, esc(v.label), v.file === s.file)).join('')}`;
      html += `<div class="mh">${esc(T.background)}</div><div class="sw">${['dark', 'gray', 'light'].map((b) => `<button data-bg="${b}" class="b-${b}${state.bg === b ? ' on' : ''}" title="${b}"></button>`).join('')}</div>`;
      html += `<div class="sep"></div>${item('data-act="hints"', esc(T.hints), state.hints)}`;
      html += `<div class="sep"></div>${item('data-act="copy"', `${icon('link')} ${esc(T.copyLink)}`, false)}${
        D.versions.length > 1 ? item('data-act="compare"', esc(T.compareVersions), false) : ''
      }${item('data-act="keys"', esc(T.shortcuts), false)}`;
      html += `<div class="ver">${esc(t('version', { v: D.version, n: screens.length }))}</div>`;
    } else if (name === 'keys') {
      html = `<div class="keys">${[
        ['←  →', T['k.prevNext']],
        ['R', T['k.restart']],
        ['G', T['k.grid']],
        ['L', T['k.list']],
        ['D', T['k.device']],
        ['F', T['k.full']],
        ['/', T['k.search']],
      ]
        .map(([k, v]) => `<div><kbd>${k}</kbd><span>${esc(v)}</span></div>`)
        .join('')}</div>`;
    }
    menu.innerHTML = html;
    menu.hidden = false;
    menu.className = `menu m-${name}`;
    const r = (anchor || $('bar')).getBoundingClientRect();
    const mw = menu.offsetWidth;
    const left = name === 'keys' ? (window.innerWidth - mw) / 2 : Math.min(Math.max(8, r.left + r.width / 2 - mw / 2), window.innerWidth - mw - 8);
    menu.style.left = `${left}px`;
    menu.style.top = name === 'keys' ? '20vh' : `${r.bottom + 6}px`;
    menu.querySelector('.mi.on')?.scrollIntoView({ block: 'nearest' });
  }
  function closeMenu() {
    menuFor = null;
    menu.hidden = true;
  }

  function toast(text) {
    const t = $('toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => (t.hidden = true), 1600);
  }

  document.addEventListener('click', (e) => {
    const m = e.target.closest('[data-menu]');
    if (m) return openMenu(m.dataset.menu, m);
    const inMenu = e.target.closest('#menu');
    const b = e.target.closest('[data-act],[data-tab],[data-device],[data-zoom],[data-variant],button[data-bg]');
    if (!inMenu && menuFor && !b) closeMenu();
    if (!b || b.disabled) return;
    const ds = b.dataset;
    if (ds.tab) {
      closeMenu();
      if (state.grid) {
        state.tab = ds.tab;
        return render();
      }
      return go(inTab(ds.tab)[0].file);
    }
    if (ds.device) {
      state.device = ds.device;
      params.delete('d'); // an explicit choice replaces a ?d= from the shared link
      savePrefs();
      closeMenu();
      return render();
    }
    if (ds.zoom) {
      state.zoom = ds.zoom;
      savePrefs();
      closeMenu();
      return layoutFrame();
    }
    if (ds.variant) {
      closeMenu();
      return go(ds.variant);
    }
    if (ds.bg) {
      state.bg = ds.bg;
      savePrefs();
      document.body.dataset.bg = state.bg;
      return openMenu((menuFor = null, 'options'), document.querySelector('[data-menu="options"]'));
    }
    switch (ds.act) {
      case 'panel':
        state.panel = !state.panel;
        document.body.classList.toggle('panel-open', state.panel);
        if (state.panel) renderNav();
        break;
      case 'grid':
        state.grid = !state.grid;
        render();
        break;
      case 'prev':
        step(-1);
        break;
      case 'next':
        step(1);
        break;
      case 'restart':
        restart();
        break;
      case 'full':
        toggleFull();
        break;
      case 'rotate':
        state.landscape = !state.landscape;
        savePrefs();
        closeMenu();
        render();
        break;
      case 'hints':
        state.hints = !state.hints;
        savePrefs();
        closeMenu();
        toast(state.hints ? T.hintsOn : T.hintsOff);
        break;
      case 'compare':
        location.href = `${D.root}/compare?b=${D.version}`;
        break;
      case 'copy': {
        const u = new URL(location.href);
        navigator.clipboard?.writeText(u.toString());
        closeMenu();
        toast(T.copied);
        break;
      }
      case 'keys':
        menuFor = null;
        openMenu('keys');
        break;
    }
  });

  function toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.();
  }

  // Hide the chrome while presenting fullscreen; show it again when the mouse moves.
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
      if (!menu.hidden) return closeMenu();
      if (state.panel) {
        state.panel = false;
        return document.body.classList.remove('panel-open');
      }
      return;
    }
    if (k === 'ArrowRight') step(1);
    else if (k === 'ArrowLeft') step(-1);
    else if (k === 'r') restart();
    else if (k === 'g') {
      state.grid = !state.grid;
      render();
    } else if (k === 'l') {
      state.panel = !state.panel;
      document.body.classList.toggle('panel-open', state.panel);
      renderNav();
    } else if (k === 'd') openMenu('device', $('devBtn'));
    else if (k === 'f') toggleFull();
    else if (k === '/') {
      state.panel = true;
      document.body.classList.add('panel-open');
      renderNav();
      setTimeout(() => $('q').focus(), 50);
    } else return;
    e.preventDefault();
  }

  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest('input, textarea, select')) {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    onKey(e);
  });

  render();
  window.Collab.start({
    pins() {
      const el = $('pins');
      if (!el || state.grid || !iframe) return null;
      let scrollY = 0;
      try {
        scrollY = iframe.contentWindow.scrollY;
      } catch {}
      const w = el.offsetWidth;
      return {
        el,
        // x: share of the screen width; y: CSS pixels from the top of the page (so pins scroll with it).
        toPos(e) {
          const r = el.getBoundingClientRect();
          const scale = r.width / w || 1;
          return { x: (e.clientX - r.left) / scale / w, y: (e.clientY - r.top) / scale + scrollY };
        },
        place(x, y) {
          const top = y - scrollY;
          return top < -20 || top > el.offsetHeight + 20 ? null : { left: x * w, top };
        },
      };
    },
    go(msg) {
      if (msg.item && byFile.has(msg.item)) go(msg.item);
    },
    step,
    itemLabel: (file) => byFile.get(file)?.title ?? file,
    toast,
  });
})();
