/* Projects: the switcher in the account bar, New project, Settings → This project (where the audio
   is kept and moving it, show on jambi.co.uk, delete). Switching project reloads the page: every view
   is about one project. Server side: api/admin.php actions create_project / select_project /
   set_featured / delete_project / cloud_track / set_storage. Publishing has no UI since 2026-12-07
   (the server actions stay for later). */
(() => {
  'use strict';
  const A = window.JAMBI_APP;
  if (!A) return;
  const { $, h, toast, post, state } = A;

  const sel = $('#project-select');
  const NEW = '__new', DEL = '__delete';

  function render() {
    const list = state.projects;
    // local storage mode has the switcher too: its projects are the ones on this device
    const loggedIn = !!(state.session && (state.session.user || state.local));
    sel.hidden = !loggedIn;
    if (!loggedIn) return;
    sel.innerHTML = '';
    // accounts with cloud storage have both kinds of project in one list: say which is which
    const mixed = cloudAccount();
    (list || []).forEach((p) => sel.append(h('option', { value: String(p.id),
      text: `${p.title}${p.kind === 'ep' ? ' (EP)' : ''}${mixed ? (p.storage === 'device' ? ' · this computer' : ' · cloud') : ''}` })));
    sel.append(h('option', { value: NEW, text: '+ New project…' }));
    const mine = (list || []).some((p) => p.id === state.projectId);
    if (mine) sel.append(h('option', { value: DEL, text: 'Delete this project…' }));
    if (state.projectId && !mine) {
      // looking at someone else's published project
      sel.prepend(h('option', { value: '', text: `Viewing: ${state.settings.album_title}`, disabled: true }));
      sel.value = '';
    } else if (!state.projectId && state.view !== 'player') {
      sel.prepend(h('option', { value: '', text: 'My projects…', disabled: true }));
      sel.value = '';
    } else sel.value = state.projectId ? String(state.projectId) : NEW;

    const isAdmin = !!state.session.admin && !state.local;
    const cur = (list || []).find((p) => p.id === state.projectId);
    $('#project-card-title').textContent = cur ? cur.title : '';
    $('#featured-row').hidden = !isAdmin || !cur;
    if (isAdmin && cur) {
      $('#featured-status').textContent = cur.featured
        ? 'jambi.co.uk shows this project.'
        : 'jambi.co.uk shows another project.';
      $('#featured-btn').hidden = cur.featured;
    }
    $('#album-key-box').hidden = !isAdmin || !cur || !cur.featured;
    renderStorage(cur);
  }

  // logged in (not local mode) with cloud storage given by the admin
  const cloudAccount = () => !state.local && !!(state.session && state.session.user && state.session.user.plan !== 'free');

  // ------------------------------------------------------------------ where the audio is kept
  let moving = false;
  function renderStorage(cur) {
    const box = $('#storage-box');
    box.hidden = !cur || state.local || !(state.session && state.session.user);
    if (box.hidden) return;
    const device = cur.storage === 'device' || !cloudAccount();
    $('#storage-status').textContent = device
      ? (cloudAccount() ? 'On this computer: the audio stays in this browser and nothing is uploaded. Open the project in another browser and you add the files there.'
        : 'In this browser: a free account keeps your audio on this computer. Nothing is uploaded.')
      : 'In the cloud: the audio is on our server, so the project plays on any device you log in on.';
    const btn = $('#storage-btn');
    btn.hidden = !cloudAccount();
    if (!moving) btn.textContent = device ? 'Move to the cloud' : 'Move to this computer';
    btn.disabled = moving;
  }

  // Move the project on screen. To the cloud: upload every track's audio from this browser, then
  // switch. To this computer: download every track into this browser, then switch (the server
  // deletes its copies). Either way, nothing changes until every file has made it.
  const tick = (i, n, what) => {
    $('#storage-progress').hidden = false;
    $('#storage-progress').firstElementChild.style.width = ((i / n) * 100).toFixed(1) + '%';
    $('#storage-btn').textContent = `${what} ${i + 1} of ${n}…`;
  };
  async function moveProject() {
    const cur = (state.projects || []).find((p) => p.id === state.projectId);
    if (!cur || moving) return;
    const L = A.LOCAL, toCloud = cur.storage === 'device';
    const tracks = state.tracks.slice();
    if (toCloud) {
      const missing = tracks.filter((t) => t.device && !t.url);
      if (missing.length) { toast(`${missing.length} track${missing.length === 1 ? " isn't" : "s aren't"} in this browser: add the audio (Tracks → Add audio here) or delete ${missing.length === 1 ? 'it' : 'them'} first.`, true); return; }
    }
    moving = true; renderStorage(cur);
    try {
      if (toCloud) {
        const todo = tracks.filter((t) => t.device);
        for (let i = 0; i < todo.length; i++) {
          tick(i, todo.length, 'Uploading');
          const file = await L.deviceFile('track', todo[i].id);
          if (!file) throw new Error(`“${todo[i].title}” isn't in this browser any more`);
          const upload_id = await A.sendAudio(file, 'track', () => {}, null, true);
          await post('api/admin.php', { action: 'cloud_track', id: todo[i].id, upload_id });
        }
        await post('api/admin.php', { action: 'set_storage', to: 'cloud' });
        for (const t of todo) await L.dropDevice('track', t.id).catch(() => {}); // the server has them now
      } else {
        const todo = tracks.filter((t) => !t.device);
        for (let i = 0; i < todo.length; i++) {
          tick(i, todo.length, 'Downloading');
          const r = await fetch(todo[i].url, { credentials: 'same-origin' });
          if (!r.ok) throw new Error(`Could not download “${todo[i].title}” (HTTP ${r.status})`);
          const blob = await r.blob();
          const ext = todo[i].format || (/flac/.test(blob.type) ? 'flac' : 'mp3');
          await L.attachDevice(new File([blob], `${todo[i].title}.${ext}`, { type: blob.type }), 'track', todo[i].id, todo[i].version);
        }
        await post('api/admin.php', { action: 'set_storage', to: 'device' });
      }
      moving = false; // done: the reload mustn't ask "leave site?"
      toast(toCloud ? 'Moved to the cloud' : 'Moved to this computer');
      setTimeout(() => location.reload(), 700);
    } catch (err) {
      moving = false;
      $('#storage-progress').hidden = true;
      renderStorage(cur);
      toast(`Stopped: ${err.message}. Nothing is lost; press the button again to finish.`, true);
    }
  }
  $('#storage-btn').addEventListener('click', moveProject);
  window.addEventListener('beforeunload', (e) => { if (moving) { e.preventDefault(); e.returnValue = ''; } });


  // reload into the chosen project (local mode stays local)
  const go = () => { location.href = location.pathname + (state.local ? '?local' : ''); };

  sel.addEventListener('change', async () => {
    if (sel.value === NEW) { openNew(); return; }
    if (sel.value === DEL) {
      // the delete form lives in Settings → This project; open it there
      sel.value = String(state.projectId);
      const tab = $('#admin-tabs button[data-tab="settings"]');
      if (tab) tab.click();
      const box = $('#delete-project-box');
      box.open = true;
      box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('#delete-project-form').confirm.focus({ preventScroll: true });
      return;
    }
    try { await post('api/admin.php', { action: 'select_project', project_id: sel.value }); go(); } catch (err) { toast(err.message, true); render(); }
  });

  // ------------------------------------------------------------------ new project
  const dlg = $('#project-dialog'), form = $('#project-form');
  function openNew(first = false) {
    form.reset();
    if (state.settings && state.settings.artist) form.artist.value = state.settings.artist;
    $('#project-err').textContent = '';
    $('#project-dialog-intro').hidden = !first;
    $('#project-dialog-title').textContent = first ? 'Your first project' : 'New project';
    $('#project-cancel').hidden = first;
    $('#project-storage').hidden = !cloudAccount();
    dlg.showModal();
    form.title.focus();
  }
  $('#project-cancel').addEventListener('click', () => { dlg.close(); render(); });
  dlg.addEventListener('cancel', (e) => { if ($('#project-cancel').hidden) e.preventDefault(); else render(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!form.title.value.trim()) { $('#project-err').textContent = 'Give it a title'; form.title.focus(); return; }
    try {
      await post('api/admin.php', { action: 'create_project', title: form.title.value.trim(), artist: form.artist.value.trim(), kind: form.kind.value, storage: form.storage.value, project_id: '' });
      A.ping(state.local ? 'local_project' : 'project');
      go();
    } catch (err) { $('#project-err').textContent = err.message; }
  });

  // ------------------------------------------------------------------ this project
  $('#featured-btn').addEventListener('click', async () => {
    try {
      const res = await post('api/admin.php', { action: 'set_featured' });
      state.projects = res.projects; render();
      toast('jambi.co.uk now plays this project');
    } catch (err) { toast(err.message, true); }
  });
  // album key for jambi.co.uk's Sync button (api/album_sync.php). A new key replaces the old one,
  // so the first click only asks.
  let keyArmed = false;
  $('#album-key-btn').addEventListener('click', async () => {
    const btn = $('#album-key-btn');
    if (!keyArmed) {
      keyArmed = true;
      btn.textContent = 'Sure? Replaces the old key';
      setTimeout(() => { keyArmed = false; btn.textContent = 'Make album key'; }, 4000);
      return;
    }
    keyArmed = false;
    btn.textContent = 'Make album key';
    try {
      const res = await post('api/album_sync.php', { action: 'make_key' });
      const out = $('#album-key-out');
      out.value = res.key;
      out.hidden = false;
      out.select();
      try { await navigator.clipboard.writeText(res.key); toast('Album key copied: paste it into jambi.co.uk/admin.php'); }
      catch (e) { toast('Copy the album key and paste it into jambi.co.uk/admin.php'); }
    } catch (err) { toast(err.message, true); }
  });

  $('#delete-project-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const typed = e.target.confirm.value.trim();
    if (typed !== state.settings.album_title) { toast('Type the project title exactly to confirm', true); return; }
    try {
      await post('api/admin.php', { action: 'delete_project', confirm: typed });
      toast('Project deleted');
      setTimeout(go, 600);
    } catch (err) { toast(err.message, true); }
  });

  document.addEventListener('jambi:projects', render);
  document.addEventListener('jambi:session', (e) => {
    render();
    // logged in with no projects yet: start one
    if (e.detail && (e.detail.user || e.detail.local) && !state.projectId && state.view === 'player') openNew(true);
  });
  if (state.session) render();
})();
