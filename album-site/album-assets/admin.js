/* jambi.co.uk admin panel (admin.php): log in, connect to MixHog, Sync, and the listener settings.
   Talks to album-api.php. A sync is: sync_start (what needs copying) → sync_file per file → sync_finish. */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const mode = document.body.dataset.mode;
  let csrf = document.body.dataset.csrf || '';

  async function api(action, data = {}) {
    const fd = new FormData();
    fd.append('action', action);
    for (const [k, v] of Object.entries(data)) fd.append(k, v);
    const res = await fetch('album-api.php', { method: 'POST', body: fd, headers: { 'X-CSRF-Token': csrf }, credentials: 'same-origin' });
    let json = null;
    try { json = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok || !json || json.error) throw new Error((json && json.error) || `The server answered ${res.status}`);
    return json;
  }
  let toastT = 0;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove('show'), 2600);
  }
  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'text') el.textContent = v; else if (k === 'class') el.className = v; else el.setAttribute(k, v === true ? '' : v);
    }
    kids.flat().forEach((c) => c != null && el.append(c));
    return el;
  };
  const fmtMB = (b) => (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB';
  const when = (iso) => { try { return new Date(iso).toLocaleString(); } catch (e) { return iso; } };

  // ---------------------------------------------------------------- setup / login
  if (mode === 'setup' || mode === 'login') {
    const form = $(mode === 'setup' ? '#setup-form' : '#login-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#err').textContent = '';
      if (mode === 'setup' && /^\s*MIXHOGALBUM1\./i.test(form.code.value)) {
        $('#err').textContent = 'That\'s the album key from MixHog: keep it for the next step. Here, enter the 8-character code from SETUP-CODE.txt.';
        form.code.value = '';
        form.code.focus();
        return;
      }
      try {
        await api(mode, Object.fromEntries(new FormData(form)));
        location.reload();
      } catch (err) { $('#err').textContent = err.message; }
    });
    return;
  }

  // ---------------------------------------------------------------- the panel
  let st = null;
  function render(s) {
    st = s;
    // album + connection
    const row = $('#album-row');
    row.innerHTML = '';
    if (s.album) {
      if (s.album.cover) row.append(h('img', { class: 'admin-cover', src: s.album.cover, alt: '' }));
      row.append(h('div', {}, h('div', { text: s.album.title, style: 'font-weight:600;font-size:18px' }),
        h('div', { class: 'hint', style: 'margin:0', text: `${s.album.artist ? s.album.artist + ' · ' : ''}${s.tracks.length} tracks` })));
    }
    $('#sync-when').textContent = s.album ? `Last synced ${when(s.album.synced_at)}` : 'Not synced yet';
    $('#link-status').textContent = s.linked ? `Connected to ${s.linked.site}.` : 'Not connected to MixHog yet.';
    $('#link-form-row').hidden = !!s.linked;
    $('#link-help').hidden = !!s.linked;
    $('#sync-btn').disabled = !s.linked;
    if (s.linked && !$('#change-link')) {
      const b = h('button', { class: 'link-btn', type: 'button', id: 'change-link', text: 'Use a different key' });
      b.addEventListener('click', () => { $('#link-form-row').hidden = false; $('#link-help').hidden = false; b.remove(); $('#link-key').focus(); });
      $('#link-status').append(' ', b);
    }

    // settings
    const f = $('#settings-form');
    f.note.value = s.settings.note || '';
    f.show_bounce.checked = !!s.settings.show_bounce;
    f.downloads.checked = !!s.settings.downloads;
    f.gapless.checked = !!s.settings.gapless;
    const body = $('#track-rows');
    body.innerHTML = '';
    $('#no-tracks').hidden = s.tracks.length > 0;
    s.tracks.forEach((t, i) => {
      const show = h('input', { type: 'checkbox', 'aria-label': `Show ${t.title}` });
      show.checked = !t.hidden;
      const dl = h('select', { 'aria-label': `Download ${t.title}` },
        h('option', { value: 'default', text: 'Album setting' }), h('option', { value: 'on', text: 'Always' }), h('option', { value: 'off', text: 'Never' }));
      dl.value = t.download;
      const tr = h('tr', { 'data-id': t.id, class: t.hidden ? 'hidden-row' : '' },
        h('td', { class: 'mono', text: i + 1 }),
        h('td', {}, t.title, t.available ? null : h('span', { class: 'badge warn', text: 'not synced', title: 'Its audio is only in the browser on MixHog: move the project to the cloud there, then Sync' })),
        h('td', { class: 'mono', text: t.bounce == null ? '–' : t.bounce }),
        h('td', {}, show),
        h('td', {}, dl));
      show.addEventListener('change', () => tr.classList.toggle('hidden-row', !show.checked));
      body.append(tr);
    });
  }

  async function refresh() {
    try { render(await api('status')); } catch (err) { $('#sync-err').textContent = err.message; }
  }

  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const tracks = {};
    document.querySelectorAll('#track-rows tr').forEach((tr) => {
      tracks[tr.dataset.id] = { hidden: !tr.querySelector('input').checked, download: tr.querySelector('select').value };
    });
    $('#settings-err').textContent = '';
    try {
      render(await api('settings', {
        note: f.note.value, show_bounce: f.show_bounce.checked ? '1' : '0', downloads: f.downloads.checked ? '1' : '0',
        gapless: f.gapless.checked ? '1' : '0', tracks: JSON.stringify(tracks),
      }));
      toast('Saved: the site shows the changes now');
    } catch (err) { $('#settings-err').textContent = err.message; }
  });

  $('#link-btn').addEventListener('click', async () => {
    $('#sync-err').textContent = '';
    const btn = $('#link-btn');
    btn.disabled = true;
    try {
      const res = await api('link', { key: $('#link-key').value });
      $('#link-key').value = '';
      render(res);
      toast(`Connected: "${res.project}". Click Sync now to copy it.`);
    } catch (err) { $('#sync-err').textContent = err.message; } finally { btn.disabled = false; }
  });

  // ---- Sync: copy each new or changed file, one request each
  $('#sync-btn').addEventListener('click', async () => {
    const btn = $('#sync-btn'), log = $('#sync-log'), bar = $('#sync-progress i');
    btn.disabled = true;
    log.innerHTML = '';
    $('#sync-err').textContent = '';
    $('#sync-progress').hidden = false;
    bar.style.width = '0%';
    const step = (t) => { $('#sync-step').textContent = t; };
    const say = (t, cls) => log.append(h('li', { class: cls || null, text: t }));
    let unload = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', unload);
    try {
      step('Asking MixHog what\'s changed…');
      const plan = await api('sync_start');
      if (plan.missing.length) {
        say(`${plan.missing.length} track${plan.missing.length === 1 ? ' is' : 's are'} only in your browser on MixHog and can't be copied: ${plan.missing.join(', ')}. Move the project to the cloud on MixHog (Settings → This project), then Sync again.`, 'err');
      }
      const total = plan.need.reduce((a, f) => a + f.size, 0) || 1;
      let done = 0;
      for (const [i, f] of plan.need.entries()) {
        step(`Copying ${i + 1} of ${plan.need.length}: ${f.title} (${fmtMB(f.size)})`);
        await api('sync_file', { kind: f.kind, id: f.id });
        done += f.size;
        bar.style.width = `${Math.round((done / total) * 100)}%`;
      }
      step('Finishing…');
      const res = await api('sync_finish');
      bar.style.width = '100%';
      step(plan.need.length ? `Copied ${plan.need.length} file${plan.need.length === 1 ? '' : 's'} (${fmtMB(total)}).` : 'Everything was already up to date.');
      if (res.added.length) say(`New: ${res.added.join(', ')}`);
      if (res.updated.length) say(`Updated: ${res.updated.join(', ')}`);
      if (res.removed.length) say(`Removed: ${res.removed.join(', ')}`);
      render(res);
      toast('Synced');
    } catch (err) {
      $('#sync-err').textContent = err.message;
      step('');
    } finally {
      window.removeEventListener('beforeunload', unload);
      btn.disabled = !(st && st.linked);
    }
  });

  $('#password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#password-err').textContent = '';
    try {
      const res = await api('password', Object.fromEntries(new FormData(e.target)));
      csrf = res.csrf;
      e.target.reset();
      toast('Password changed. Other sessions are logged out.');
    } catch (err) { $('#password-err').textContent = err.message; }
  });
  $('#logout-btn').addEventListener('click', async () => {
    try { await api('logout'); } catch (e) { /* ignore */ }
    location.reload();
  });

  refresh();
})();
