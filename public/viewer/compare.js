// Two versions side by side. Each frame is an embedded viewer; when one moves to another screen or
// slide, the other follows. The selects swap versions without losing the place.
(() => {
  const fa = document.getElementById('fa');
  const fb = document.getElementById('fb');
  const root = location.pathname.replace(/\/compare$/, '');
  let current = null;
  let syncing = false;

  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.data?.type !== 'pv:at') return;
    const from = e.source === fa.contentWindow ? fa : e.source === fb.contentWindow ? fb : null;
    if (!from) return;
    current = e.data.item;
    if (syncing) return;
    const other = from === fa ? fb : fa;
    syncing = true;
    other.contentWindow.postMessage({ type: 'pv:go', item: current }, location.origin);
    setTimeout(() => (syncing = false), 300);
  });

  function swap(frame, n) {
    frame.addEventListener(
      'load',
      () => setTimeout(() => current && frame.contentWindow.postMessage({ type: 'pv:go', item: current }, location.origin), 400),
      { once: true },
    );
    frame.src = `${root}?v=${n}&embed=1&notrack=1`;
  }
  const sa = document.getElementById('ca');
  const sb = document.getElementById('cb');
  sa.addEventListener('change', () => swap(fa, sa.value));
  sb.addEventListener('change', () => swap(fb, sb.value));
  const sync = () => history.replaceState(null, '', `${root}/compare?a=${sa.value}&b=${sb.value}`);
  sa.addEventListener('change', sync);
  sb.addEventListener('change', sync);
})();
