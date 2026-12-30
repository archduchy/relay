// Page changes (app.css @view-transition): the top bar and the lens carry their names only while one runs.
// A plain script in the head of every page: it has to listen before the page is first drawn.
(() => {
  const root = document.documentElement;
  // skipped: the browser shows the new page without the change (a reload, a hidden window, the next change)
  const skipped = (err) => { if (err.name !== 'AbortError' && err.name !== 'InvalidStateError') console.error('page change:', err); };
  window.addEventListener('pageswap', (e) => {
    if (!e.viewTransition) return;
    root.classList.add('vt');
    for (const p of [e.viewTransition.ready, e.viewTransition.finished]) p.catch(skipped);
  });
  window.addEventListener('pagereveal', (e) => {
    if (!e.viewTransition) return;
    root.classList.add('vt');
    e.viewTransition.ready.catch(skipped);
    e.viewTransition.finished.catch(skipped).then(() => root.classList.remove('vt'));
  });
})();
