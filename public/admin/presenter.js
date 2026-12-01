// Presenter view: current slide, next slide, speaker notes, timer, and an audience window that follows.
// Slides are embedded viewers on the public host, steered with postMessage.
const P = window.PRESENTER;
const T = P.t || {};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const url = (n, extra = '') => `${P.viewer}/${n}?v=${P.version}&pt=${encodeURIComponent(P.token)}&po=${encodeURIComponent(location.origin)}${extra}`;

let index = 0;
let audience = null;
let count = Math.max(1, P.count || 1); // PDFs report their page count once loaded

document.getElementById('app').innerHTML = `
<header><b>${esc(P.title)}</b><span id="clock"></span>
  <div class="timer"><span id="elapsed">00:00</span><button id="tPlay">${esc(T.pStart)}</button><button id="tReset">${esc(T.pReset)}</button></div>
  <button id="openAud" class="primary">${esc(T.pAudience)}</button></header>
<main>
  <section class="now"><div class="frame"><iframe id="cur" src="${url(1, '&bare=1')}" title="current"></iframe></div>
    <nav><button id="prev">‹</button><span id="pos"></span><button id="next">›</button></nav></section>
  <aside>
    <div class="nextwrap"><div class="lbl">${esc(T.pNext)}</div><div class="frame small"><iframe id="nxt" title="next" tabindex="-1"></iframe></div><div id="nextTitle" class="muted"></div></div>
    <div class="notes"><div class="lbl">${esc(T.pNotes)}</div><div id="notes"></div></div>
  </aside>
</main>
<footer id="strip"></footer>`;

const $ = (id) => document.getElementById(id);
const cur = $('cur');
const nxt = $('nxt');

const renderStrip = () =>
  ($('strip').innerHTML = Array.from({ length: count }, (_, i) => `<button data-i="${i}" title="${esc(P.slides[i]?.title || '')}">${i + 1}</button>`).join(''));
renderStrip();

function send(win, msg) {
  win?.postMessage(msg, P.origin);
}

function show(i, { fromViewer = false } = {}) {
  index = Math.max(0, Math.min(i, count - 1));
  if (!fromViewer) {
    send(cur.contentWindow, { type: 'pv:go', n: index + 1 });
    send(audience, { type: 'pv:go', n: index + 1 });
  }
  const nextN = Math.min(index + 2, count);
  const nextSrc = url(nextN, '&bare=1&notrack=1');
  if (nxt.dataset.n !== String(nextN)) {
    nxt.dataset.n = String(nextN);
    nxt.src = nextSrc;
  }
  $('pos').textContent = `${index + 1} / ${count}`;
  $('nextTitle').textContent = index + 1 < count ? P.slides[index + 1]?.title || (T.pPageN || '{n}').replace('{n}', index + 2) : T.pEnd;
  const notes = P.slides[index]?.notes;
  $('notes').innerHTML = notes ? esc(notes).replace(/\n/g, '<br>') : `<span class="muted">${esc(T.pNoNotes)}</span>`;
  document.querySelectorAll('#strip button').forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === index));
}

/** Steps through the deck's own builds; both decks report the slide they land on. */
function step(dir) {
  if (P.kind === 'deck') {
    send(cur.contentWindow, { type: 'pv:step', dir });
    send(audience, { type: 'pv:step', dir });
  } else show(index + dir);
}

window.addEventListener('message', (e) => {
  if (e.origin !== P.origin || e.data?.type !== 'pv:at' || e.source !== cur.contentWindow) return;
  if (e.data.count > 0 && e.data.count !== count) {
    count = e.data.count;
    renderStrip();
    show(index, { fromViewer: true });
  }
  const n = Number(e.data.item);
  if (n && n - 1 !== index) show(n - 1, { fromViewer: true });
});

$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('strip').onclick = (e) => {
  const b = e.target.closest('button');
  if (b) show(Number(b.dataset.i));
};
$('openAud').onclick = () => {
  audience = window.open(url(index + 1, '&follow=1'), 'pv-audience', 'popup,width=1280,height=720');
  setTimeout(() => send(audience, { type: 'pv:go', n: index + 1 }), 1500);
};
document.addEventListener('keydown', (e) => {
  if (['ArrowRight', 'PageDown', ' '].includes(e.key)) step(1);
  else if (['ArrowLeft', 'PageUp'].includes(e.key)) step(-1);
  else if (e.key === 'Home') show(0);
  else if (e.key === 'End') show(count - 1);
  else return;
  e.preventDefault();
});

// timer and clock
let started = 0;
let elapsed = 0;
let running = false;
const fmt = (ms) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
setInterval(() => {
  $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  $('elapsed').textContent = fmt(elapsed + (running ? Date.now() - started : 0));
}, 500);
$('tPlay').onclick = () => {
  if (running) elapsed += Date.now() - started;
  else started = Date.now();
  running = !running;
  $('tPlay').textContent = running ? T.pPause : T.pStart;
};
$('tReset').onclick = () => {
  elapsed = 0;
  started = Date.now();
};

show(0, { fromViewer: true });
