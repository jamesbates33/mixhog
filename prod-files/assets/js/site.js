/* The two sites around the player:
   - jambi.co.uk (album): just the player; the footer links to the mix tools instead of a login box
   - mixhog.app (app): the landing page for visitors. Published projects have no list any more
     (2026-12-07); a published project's page (?project=N) still opens, with Report a problem.
   app.js decides the view (body[data-view]) and announces it with jambi:view. */
(() => {
  'use strict';
  const A = window.JAMBI_APP;
  if (!A) return;
  const { $, h, getJSON, state } = A;


  // the landing's Windows download button: the newest installer in downloads/
  async function fillDownload() {
    const a = $('#lp-dl'), info = $('#lp-dl-info');
    try {
      const { download } = await getJSON('api/plugin_download.php');
      if (!download) { info.textContent = 'Coming soon.'; return; }
      const ver = (download.name.match(/(\d+\.\d+\.\d+)/) || [])[1];
      a.href = download.url; a.hidden = false;
      a.addEventListener('click', () => A.ping && A.ping('plugin_download'));
      info.textContent = [ver && 'v' + ver, (download.size / 1048576).toFixed(1) + ' MB'].filter(Boolean).join(' · ');
    } catch (e) { info.textContent = 'The download isn\'t available right now.'; }
  }


  document.addEventListener('jambi:view', (e) => {
    const { view, site, project } = e.detail;
    if (site === 'album') {
      // no accounts here: the tools live on the app (config app_url)
      $('#login-open').hidden = true;
      $('#footer-app').hidden = false;
      return;
    }
    // visitors get the header on every app page; members have the account bar
    document.addEventListener('jambi:session', (ev) => {
      const nav = $('#site-nav');
      nav.hidden = !!(ev.detail && (ev.detail.user || ev.detail.local));
      if (!nav.hidden) $('#login-open').hidden = true; // the header has Log in
    }, { once: true });
    // index.php serves the landing visible to visitors without a login cookie; any other view hides it
    const LANDING = ['#landing', '#lp-free', '#lp-how', '#features', '#lp-get', '#lp-faq', '#lp-community'];
    if (view !== 'landing') LANDING.forEach((id) => { $(id).hidden = true; });
    if (view === 'landing') {
      // been here before and made a local project: the main button goes back to it
      try { if (localStorage.getItem('mixhog-local')) $('#start-local').textContent = 'Open my projects'; } catch (err) { /* private window */ }
      LANDING.forEach((id) => { $(id).hidden = false; });
      wireShots(); fillDownload();
    }
    // a published project's page: a way to report it (Online Safety Act / copyright takedown: see legal.php?p=terms)
    if (view === 'player' && project) {
      document.addEventListener('jambi:session', () => {
        if (state.owner) return;
        const contact = document.body.dataset.contact || 'mail@mixhog.app';
        const r = $('#report-link');
        r.href = `mailto:${contact}?subject=${encodeURIComponent('Report: project ' + project)}&body=${encodeURIComponent(`Project: ${location.href}\nTrack(s):\nWhat's wrong (for copyright: the work it infringes, and that you own or act for the rights):\n`)}`;
        r.hidden = false;
      }, { once: true });
    }
  });

  // features: click a screenshot to see it full size
  function wireShots() {
    const dlg = $('#shot-dialog'), img = $('#shot-img');
    document.querySelectorAll('.f-shot').forEach((b) => b.addEventListener('click', () => {
      img.src = b.dataset.full;
      img.alt = b.querySelector('img').alt;
      dlg.showModal();
    }));
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  }
})();
