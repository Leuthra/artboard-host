// Shared by the prototype viewer (viewer.js) and the presentation viewer (slides.js):
// analytics, pinned comments, approval, watermark, palette and assets, and control by a parent window
// (presenter view, compare page). Each viewer calls Collab.start(host) once and Collab.setItem() on every change.
(() => {
  const D = window.VIEWER;
  const T = D.t || {};
  const t = (key, vars = {}) => Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, v), T[key] ?? key);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const api = (path, body) =>
    fetch(`${D.root}/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}).then((r) =>
      r.ok ? r.json() : r.json().then((j) => Promise.reject(new Error(j.error || r.status))),
    );
  const store = {
    get: (k) => {
      try {
        return localStorage.getItem(`pv:${k}`) || '';
      } catch {
        return '';
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(`pv:${k}`, v);
      } catch {}
    },
  };

  let host = null; // { pins(): { el, toPos(e), place(x, y) } | null, go(target), step(dir), itemLabel(item), toast(text), anchor }
  let item = null;

  // ---------- analytics ----------

  const track = { id: null, at: 0, ms: {}, views: {} };
  function flushItem() {
    if (track.at && item) track.ms[item] = (track.ms[item] || 0) + Math.min(Date.now() - track.at, 10 * 60 * 1000);
    track.at = document.visibilityState === 'visible' ? Date.now() : 0;
  }
  function ping() {
    if (!track.id) return;
    flushItem();
    if (!Object.keys(track.ms).length && !Object.keys(track.views).length) return;
    const body = JSON.stringify({ id: track.id, items: track.ms, views: track.views });
    track.ms = {};
    track.views = {};
    navigator.sendBeacon?.(`${D.root}/_t/ping`, body) || fetch(`${D.root}/_t/ping`, { method: 'POST', body, keepalive: true });
  }
  function startTracking() {
    if (!D.track) return;
    api('_t/start', { v: D.version })
      .then((r) => {
        track.id = r.id;
        track.at = Date.now();
        if (item) track.views[item] = (track.views[item] || 0) + 1;
      })
      .catch(() => {});
    setInterval(ping, 15000);
    document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? ping() : (track.at = Date.now())));
    window.addEventListener('pagehide', ping);
  }

  // ---------- comments ----------

  const C = { list: [], mode: false, open: false, showResolved: false, approval: null, allow: !!D.comments };
  const roots = () => C.list.filter((c) => !c.parent_id);
  const repliesOf = (id) => C.list.filter((c) => c.parent_id === id);
  const visibleRoots = (onlyItem) => roots().filter((c) => (C.showResolved || !c.resolved) && (!onlyItem || c.item === item));
  const numberOf = (c) => roots().indexOf(c) + 1;

  async function loadComments() {
    if (!D.comments && !D.approve) return;
    try {
      const r = await api(`_c?v=${D.version}`);
      C.list = r.comments;
      C.approval = r.approval;
      C.allow = r.allow && D.comments;
      renderAll();
    } catch {}
  }

  function renderPins() {
    const h = host?.pins?.();
    if (!h) return;
    h.el.classList.toggle('adding', C.mode);
    h.el.innerHTML = visibleRoots(true)
      .filter((c) => c.x !== null && c.y !== null)
      .map((c) => {
        const pos = h.place(c.x, c.y);
        return pos ? `<button class="pin${c.resolved ? ' done' : ''}" data-cid="${c.id}" style="left:${pos.left}px;top:${pos.top}px" title="${esc(c.author_name)}">${numberOf(c)}</button>` : '';
      })
      .join('');
  }

  function threadHtml(c) {
    return `<article class="cthread${c.resolved ? ' done' : ''}" data-cid="${c.id}">
  <header><span class="num">${numberOf(c)}</span><span class="cwhere">${esc(host?.itemLabel?.(c.item) ?? c.item)}</span>${c.resolved ? `<span class="tag">${esc(T.resolved)}</span>` : ''}</header>
  ${[c, ...repliesOf(c.id)].map((m) => `<div class="cmsg${m.is_team ? ' team' : ''}"><b>${esc(m.author_name)}</b>${m.is_team ? ` <span class="tag">${esc(T.team)}</span>` : ''}<p>${esc(m.body)}</p></div>`).join('')}
  ${C.allow ? `<form class="creply"><input name="body" placeholder="${esc(T.replyPh)}" maxlength="2000" required><button>${esc(T.send)}</button></form>` : ''}
</article>`;
  }

  function renderDrawer() {
    const el = document.getElementById('cdrawer');
    if (!el) return;
    el.hidden = !C.open;
    if (!C.open) return;
    const here = visibleRoots(true);
    const elsewhere = visibleRoots(false).filter((c) => c.item !== item);
    el.innerHTML = `<div class="dh"><b>${esc(T.comments)}</b><button class="ib" data-cact="close" aria-label="${esc(T.close)}">✕</button></div>
<div class="dbody">
  ${C.allow ? `<p class="hint">${esc(C.mode ? T.clickToComment : T.commentHint)}</p>` : `<p class="hint">${esc(T.commentsOff)}</p>`}
  ${here.length ? here.map(threadHtml).join('') : `<p class="muted small">${esc(T.noCommentsHere)}</p>`}
  ${elsewhere.length ? `<h4>${esc(T.otherComments)}</h4>${elsewhere.map(threadHtml).join('')}` : ''}
  ${roots().some((c) => c.resolved) ? `<label class="chk"><input type="checkbox" data-cact="resolved"${C.showResolved ? ' checked' : ''}> ${esc(T.showResolved)}</label>` : ''}
</div>`;
  }

  function renderApproval() {
    const b = document.getElementById('approveBtn');
    if (!b) return;
    const a = C.approval;
    b.classList.toggle('ok', a?.status === 'approved');
    b.classList.toggle('warn', a?.status === 'changes');
    b.textContent = a ? (a.status === 'approved' ? `✓ ${T.approved}` : T.changesRequested) : T.approve;
    b.title = a ? `${a.name}` : T.approveHint;
  }

  function renderAll() {
    renderPins();
    renderDrawer();
    renderApproval();
    const badge = document.getElementById('cbadge');
    if (badge) {
      const n = roots().filter((c) => !c.resolved).length;
      badge.textContent = n || '';
      badge.hidden = !n;
    }
  }

  function identity() {
    return { name: store.get('name'), email: D.email || store.get('email') };
  }

  function popover({ left, top, title, withNote, onSubmit, buttons }) {
    closePopover();
    const me = identity();
    const el = document.createElement('form');
    el.className = 'cpop';
    el.innerHTML = `${title ? `<b>${esc(title)}</b>` : ''}
<textarea name="body" rows="3" maxlength="2000" placeholder="${esc(withNote ? T.notePh : T.commentPh)}" ${withNote ? '' : 'required'}></textarea>
${me.name ? '' : `<input name="name" placeholder="${esc(T.yourName)}" maxlength="80" required>`}
${me.email ? '' : `<input name="email" type="email" placeholder="${esc(T.yourEmail)}" maxlength="200">`}
<div class="cpbtns"><button type="button" data-pop="cancel" class="ghost">${esc(T.cancel)}</button>${(buttons || [{ value: 'ok', label: T.send }]).map((b) => `<button value="${b.value}" class="${b.cls || ''}">${esc(b.label)}</button>`).join('')}</div>`;
    el.style.left = `${Math.max(8, Math.min(left, innerWidth - 300))}px`;
    el.style.top = `${Math.max(8, Math.min(top, innerHeight - 260))}px`;
    document.body.appendChild(el);
    el.querySelector('textarea').focus();
    el.addEventListener('click', (e) => e.target.dataset.pop === 'cancel' && closePopover());
    el.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(el);
      const name = String(f.get('name') ?? me.name).trim();
      const email = String(f.get('email') ?? me.email).trim();
      if (f.get('name')) store.set('name', name);
      if (f.get('email')) store.set('email', email);
      el.querySelectorAll('button').forEach((b) => (b.disabled = true));
      try {
        await onSubmit({ body: String(f.get('body') || '').trim(), name, email, action: e.submitter?.value });
        closePopover();
      } catch (err) {
        el.querySelectorAll('button').forEach((b) => (b.disabled = false));
        host?.toast?.(`${T.failed}: ${err.message}`);
      }
    });
    return el;
  }
  function closePopover() {
    document.querySelector('.cpop')?.remove();
  }

  async function addComment(pos, clientX, clientY) {
    popover({
      left: clientX + 12,
      top: clientY - 20,
      onSubmit: async ({ body, name, email }) => {
        const r = await api('_c', { v: D.version, item, x: pos.x, y: pos.y, body, name, email });
        C.list.push(r.comment);
        C.open = true;
        renderAll();
      },
    });
  }

  function approveDialog() {
    const b = document.getElementById('approveBtn').getBoundingClientRect();
    popover({
      left: b.right - 300,
      top: b.bottom + 8,
      title: t('approveTitle', { v: D.version }),
      withNote: true,
      buttons: [
        { value: 'changes', label: T.requestChanges, cls: 'ghost' },
        { value: 'approved', label: T.approve, cls: 'okbtn' },
      ],
      onSubmit: async ({ body, name, email, action }) => {
        const status = action === 'changes' ? 'changes' : 'approved';
        await api('_a', { v: D.version, status, name, email, note: body });
        C.approval = { status, name };
        renderApproval();
        host?.toast?.(status === 'approved' ? T.thanksApproved : T.thanksChanges);
      },
    });
  }

  function toggleComments(force) {
    C.open = force ?? !C.open;
    C.mode = C.open && C.allow;
    document.querySelector('[data-cact="toggle"]')?.classList.toggle('on', C.open);
    document.body.classList.toggle('commenting', C.mode);
    renderAll();
  }

  // ---------- palette, assets, download ----------

  function infoDrawer() {
    const el = document.getElementById('cdrawer');
    C.open = false;
    el.hidden = false;
    const kb = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
    el.innerHTML = `<div class="dh"><b>${esc(T.brandKit)}</b><button class="ib" data-cact="close" aria-label="${esc(T.close)}">✕</button></div>
<div class="dbody">
  ${D.palette.length ? `<h4>${esc(T.colours)}</h4><div class="pal">${D.palette.map((s) => `<button class="swatch" data-hex="${esc(s.hex)}" title="${esc(T.copyHex)}"><i style="background:${esc(s.hex)}"></i><span>${esc(s.name)}</span><code>${esc(s.hex)}</code></button>`).join('')}</div>` : ''}
  ${D.assets.length ? `<h4>${esc(T.downloads)}</h4>${D.assets.map((a) => `<a class="asset" href="${D.root}/assets/${encodeURIComponent(a.name)}" download><span>${esc(a.name)}</span><small>${kb(a.size)}</small></a>`).join('')}` : ''}
  ${D.download ? `<a class="asset" href="${D.download}" download><span>${esc(T.downloadFile)}</span><small>${esc(D.kind === 'pdf' ? 'PDF' : 'HTML')}</small></a>` : ''}
</div>`;
  }

  // ---------- watermark ----------

  function watermark() {
    if (!D.watermark) return;
    const el = document.createElement('div');
    el.className = 'wmark';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = Array.from({ length: 60 }, () => `<span>${esc(D.watermark)}</span>`).join('');
    document.getElementById('stage')?.appendChild(el);
  }

  // ---------- control by a parent window (presenter view, compare page) ----------

  const allowed = new Set(D.control || []);
  /** Origin of the page embedding this viewer, when it is one we accept (presenter view, compare page). */
  const parentOrigin = (() => {
    if (window.parent === window) return null;
    const given = new URLSearchParams(location.search).get('po'); // set by the presenter view (Firefox has no ancestorOrigins)
    let origin = given || location.ancestorOrigins?.[0] || null;
    if (!origin) {
      try {
        origin = new URL(document.referrer).origin;
      } catch {}
    }
    return origin && allowed.has(origin) ? origin : null;
  })();
  function announce(msg) {
    if (parentOrigin) window.parent.postMessage({ ...msg, from: 'pv' }, parentOrigin);
  }
  window.addEventListener('message', (e) => {
    if (!allowed.has(e.origin) || !e.data || typeof e.data !== 'object') return;
    if (e.data.type === 'pv:go') host?.go?.(e.data);
    else if (e.data.type === 'pv:step') host?.step?.(e.data.dir > 0 ? 1 : -1);
  });

  // ---------- events ----------

  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-cact]');
    if (a) {
      const act = a.dataset.cact;
      if (act === 'toggle') toggleComments();
      else if (act === 'close') {
        document.getElementById('cdrawer').hidden = true;
        toggleComments(false);
      } else if (act === 'approve') approveDialog();
      else if (act === 'info') infoDrawer();
      return;
    }
    const sw = e.target.closest('.swatch');
    if (sw) {
      navigator.clipboard?.writeText(sw.dataset.hex);
      host?.toast?.(t('copiedHex', { hex: sw.dataset.hex }));
      return;
    }
    const pin = e.target.closest('.pin');
    if (pin) {
      toggleComments(true);
      document.querySelector(`.cthread[data-cid="${pin.dataset.cid}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      document.querySelectorAll('.cthread.hl').forEach((x) => x.classList.remove('hl'));
      document.querySelector(`.cthread[data-cid="${pin.dataset.cid}"]`)?.classList.add('hl');
      return;
    }
    const h = host?.pins?.();
    if (C.mode && h && e.target === h.el) {
      const pos = h.toPos(e);
      if (pos) addComment(pos, e.clientX, e.clientY);
    }
  });
  document.addEventListener('change', (e) => {
    if (e.target.dataset?.cact === 'resolved') {
      C.showResolved = e.target.checked;
      renderAll();
    }
  });
  document.addEventListener('submit', async (e) => {
    const f = e.target.closest('.creply');
    if (!f) return;
    e.preventDefault();
    const parent = f.closest('.cthread').dataset.cid;
    const me = identity();
    if (!me.name) {
      const r = f.getBoundingClientRect();
      return popover({
        left: r.left,
        top: r.top - 120,
        onSubmit: async ({ body, name, email }) => {
          const res = await api('_c', { v: D.version, item: C.list.find((c) => c.id === parent)?.item ?? item, parent_id: parent, body, name, email });
          C.list.push(res.comment);
          renderAll();
        },
      });
    }
    const body = new FormData(f).get('body');
    const res = await api('_c', { v: D.version, item: C.list.find((c) => c.id === parent)?.item ?? item, parent_id: parent, body, name: me.name, email: me.email }).catch((err) => host?.toast?.(err.message));
    if (res) {
      C.list.push(res.comment);
      renderAll();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePopover();
    if (e.key === 'c' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.target.closest('input,textarea,select') && C.allow) toggleComments();
  });

  // ---------- public API ----------

  window.Collab = {
    /** Buttons for the viewer's top bar. */
    buttons() {
      if (D.embed) return '';
      return `${D.comments ? `<button class="ib cbtn" data-cact="toggle" title="${esc(T.commentsKey)}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4h12v9H9l-4 3v-3H4z"/></svg><span id="cbadge" hidden></span></button>` : ''}
${D.palette.length || D.assets.length || D.download ? `<button class="ib" data-cact="info" title="${esc(T.brandKit)}"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3a7 7 0 1 0 0 14c1 0 1.5-.6 1.5-1.3 0-.9-.8-1.2-.8-2 0-.7.6-1.2 1.4-1.2H14a3 3 0 0 0 3-3C17 5.6 14 3 10 3z"/><circle cx="6.5" cy="9" r="1"/><circle cx="9" cy="6" r="1"/><circle cx="13" cy="6.5" r="1"/></svg></button>` : ''}
${D.approve ? `<button class="appr" id="approveBtn" data-cact="approve">${esc(T.approve)}</button>` : ''}`;
    },
    start(h) {
      host = h;
      if (!document.getElementById('cdrawer')) {
        const d = document.createElement('aside');
        d.id = 'cdrawer';
        d.className = 'cdrawer';
        d.hidden = true;
        document.getElementById('app').appendChild(d);
      }
      watermark();
      startTracking();
      loadComments();
      renderApproval();
    },
    /** Call whenever the screen or slide changes (null in grid views). */
    setItem(next) {
      if (next === item) return;
      flushItem();
      item = next;
      if (item) {
        track.views[item] = (track.views[item] || 0) + 1;
        announce({ type: 'pv:at', item, count: host?.count?.() });
      }
      closePopover();
      renderAll();
    },
    /** Pins need re-placing after scrolling or resizing. */
    refresh: renderPins,
    announce,
  };
})();
