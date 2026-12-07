/* Local storage mode: the app's server API answered from this browser (PLAN.md, phase L1).
   Projects, tracks, references, analyses and the audio itself live in IndexedDB on this device;
   nothing is uploaded. app.js sends api/tracks.php, api/admin.php and uploads here while a
   local project is open (state.local) and gets back the same JSON the PHP returns, so the rest
   of the app can't tell the difference.

   IndexedDB "mixhog" (v1):
     projects  {id, title, artist, kind, allow_downloads, release_mode, eq_detail, cover_file, created}
     tracks    {id, project_id, position, title, file_id, original_name, file_size, duration, version, bounce, lyrics, waveform, updated}
     refs      {id, title, file_id, original_name, file_size, added}
     analyses  {track_id, version, summary, created}     key [track_id, version]
     files     {id, blob, name, size, kind: upload|track|ref|cover, created}
     meta      {key, value}                              last_project
     device    {kind, id, version, blob, name, size, created}   key [kind, id]   (v2)
   "device": free accounts (plan free, migration 014) keep their projects, track details and
   analyses on the server but the audio here, under the server's track / reference id. The server
   marks those rows `device: true` with url null; fillDevice() puts this browser's copy in.
   Project ids are shown as "L<n>" so they can never be mistaken for a server project; track and
   reference ids are plain numbers, like the server's. Blobs are stored as is: browsers keep them
   on disk and hand back a lazy File, so a 300 MB WAV isn't read into memory to play it. */
(() => {
  'use strict';
  if (!window.indexedDB) return;

  const DB_NAME = 'mixhog', DB_VERSION = 2;
  const MAX_TRACK_MB = 400, MAX_PROJECTS = 50;
  const AUDIO_MIME = { mp3: 'audio/mpeg', flac: 'audio/flac', wav: 'audio/wav' };
  const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

  // ------------------------------------------------------------------ IndexedDB helpers
  let dbp = null;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const d = req.result;
          if (e.oldVersion < 1) {
            d.createObjectStore('projects', { keyPath: 'id', autoIncrement: true });
            d.createObjectStore('tracks', { keyPath: 'id', autoIncrement: true }).createIndex('project_id', 'project_id');
            d.createObjectStore('refs', { keyPath: 'id', autoIncrement: true });
            d.createObjectStore('analyses', { keyPath: ['track_id', 'version'] }).createIndex('track_id', 'track_id');
            d.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
            d.createObjectStore('meta', { keyPath: 'key' });
          }
          if (e.oldVersion < 2) d.createObjectStore('device', { keyPath: ['kind', 'id'] });
        };
        req.onsuccess = () => {
          const d = req.result;
          // another tab upgraded the database: let it, this tab reloads its data on the next visit
          d.onversionchange = () => { d.close(); dbp = null; };
          resolve(d);
        };
        req.onerror = () => reject(new Error('This browser won\'t let the app store data (' + (req.error && req.error.message) + '). Private windows often block it.'));
        req.onblocked = () => reject(new Error('Close the app\'s other tabs and reload'));
      });
    }
    return dbp;
  }
  const done = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
  // one request in its own transaction (each step of an action is its own; nothing here needs more)
  async function run(store, mode, fn) {
    const tx = (await db()).transaction(store, mode);
    const result = await done(fn(tx.objectStore(store)));
    if (mode === 'readwrite') await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = tx.onabort = () => reject(tx.error || new Error('Saving failed')); });
    return result;
  }
  const get = (store, key) => run(store, 'readonly', (s) => s.get(key));
  const all = (store) => run(store, 'readonly', (s) => s.getAll());
  const byIndex = (store, index, key) => run(store, 'readonly', (s) => s.index(index).getAll(key));
  const put = (store, value) => run(store, 'readwrite', (s) => s.put(value));
  const del = (store, key) => run(store, 'readwrite', (s) => s.delete(key));

  // ------------------------------------------------------------------ errors, ids, cleaning
  function fail(msg, status = 400) { const e = new Error(msg); e.status = status; throw e; }
  const pid = (id) => 'L' + id;
  const unpid = (v) => { const m = /^L(\d+)$/.exec(String(v == null ? '' : v)); return m ? Number(m[1]) : 0; };
  const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
  const squash = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  function cleanTitle(v, max = 200) { const t = squash(v); if (!t) fail('Title is required'); return t.slice(0, max); }
  const cleanBounce = (v) => (/^\d{1,6}$/.test(String(v == null ? '' : v).trim()) ? Number(String(v).trim()) : null);
  function cleanDuration(v) { const d = Number(v); return v !== '' && v != null && Number.isFinite(d) && d > 0 && d < 100000 ? Math.round(d * 100) / 100 : null; }
  function cleanWaveform(v) {
    if (v == null || v === '') return null;
    let a; try { a = typeof v === 'string' ? JSON.parse(v) : v; } catch (e) { return null; }
    return Array.isArray(a) && a.length >= 100 && a.length <= 4000 && a.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) ? a : null;
  }
  const ext = (name) => (/\.([a-z0-9]+)$/i.exec(name || '') || [])[1]?.toLowerCase() || '';

  // ------------------------------------------------------------------ files and blob URLs
  const urls = new Map(); // file id -> blob: URL, for the life of the page
  async function fileUrl(id) {
    if (id == null) return null;
    if (!urls.has(id)) {
      const f = await get('files', id);
      if (!f) return null;
      urls.set(id, URL.createObjectURL(f.blob));
    }
    return urls.get(id);
  }
  async function dropFile(id) {
    if (id == null) return;
    if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
    await del('files', id);
  }
  // an upload_id from putUpload(), claimed by add_track / replace_file / add_ref
  async function claim(uploadId, kind) {
    const f = await get('files', Number(uploadId));
    if (!f || f.kind !== 'upload') fail('Upload not found: start again', 404);
    f.kind = kind;
    await put('files', f);
    return f;
  }

  // ------------------------------------------------------------------ storage (the bar's meter)
  let persistAsked = false;
  async function storage() {
    // sizes are kept beside the blobs; reading the records doesn't read the audio itself
    let used = 0;
    for (const f of await all('files')) if (f.kind !== 'upload') used += f.size || 0;
    for (const f of await all('device')) used += f.size || 0;
    let quota = null;
    try { const est = await navigator.storage.estimate(); quota = est.quota ? Math.max(0, est.quota - (est.usage || 0)) + used : null; } catch (e) { /* unknown */ }
    let persisted = null;
    try { persisted = await navigator.storage.persisted(); } catch (e) { /* unknown */ }
    return { used, limit: quota, local: true, persisted };
  }
  async function checkSpace(add, free = 0) {
    try {
      const est = await navigator.storage.estimate();
      if (est.quota && (est.usage || 0) - free + add > est.quota * 0.98) {
        fail(`Not enough space on this device for the browser to keep this file (${(add / 1048576).toFixed(1)} MB). Delete a track or reference, or free some disk space.`, 413);
      }
    } catch (e) { if (e.status) throw e; }
  }
  // ask once that the browser never clears this site's data on its own (it may say no)
  function persist() {
    if (persistAsked || !navigator.storage || !navigator.storage.persist) return;
    persistAsked = true;
    navigator.storage.persisted().then((p) => p || navigator.storage.persist()).catch(() => {});
  }

  // ------------------------------------------------------------------ shapes (as the PHP returns them)
  async function settingsOf(p) {
    if (!p) return { id: null, artist: '', album_title: '', kind: 'lp', allow_downloads: false, release_mode: false, eq_detail: 3, cover: null, visibility: 'private', local: true };
    return {
      id: pid(p.id), artist: p.artist, album_title: p.title, kind: p.kind,
      allow_downloads: !!p.allow_downloads, release_mode: !!p.release_mode,
      eq_detail: [3, 6, 12, 24].includes(p.eq_detail) ? p.eq_detail : 3,
      cover: await fileUrl(p.cover_file), visibility: 'private', published_at: null, local: true,
    };
  }
  async function projectsList() {
    return (await all('projects')).sort((a, b) => a.title.localeCompare(b.title))
      .map((p) => ({ id: pid(p.id), title: p.title, artist: p.artist, kind: p.kind, featured: false, visibility: 'private', local: true }));
  }
  async function tracksOf(projectId) {
    const rows = (await byIndex('tracks', 'project_id', projectId)).sort((a, b) => a.position - b.position || a.id - b.id);
    return Promise.all(rows.map(async (t) => ({
      id: t.id, position: t.position, title: t.title,
      url: await fileUrl(t.file_id),
      format: ext(t.original_name) || 'mp3',
      duration: t.duration, size: t.file_size, version: t.version, updated: t.updated,
      lyrics: t.lyrics || null, waveform: t.waveform || null, bounce: t.bounce,
      file: t.original_name, // local only: the download's file name
    })));
  }
  async function refsList() {
    const rows = (await all('refs')).sort((a, b) => a.title.localeCompare(b.title));
    return Promise.all(rows.map(async (r) => {
      const e = ext(r.original_name);
      return { id: r.id, title: r.title, file: r.original_name, size: r.file_size, format: e, mime: AUDIO_MIME[e] || 'audio/mpeg', url: await fileUrl(r.file_id), added: r.added };
    }));
  }
  async function renumber(projectId) {
    const rows = (await byIndex('tracks', 'project_id', projectId)).sort((a, b) => a.position - b.position || a.id - b.id);
    for (let i = 0; i < rows.length; i++) if (rows[i].position !== i + 1) { rows[i].position = i + 1; await put('tracks', rows[i]); }
  }
  // keep the analyses of the current and the previous bounce only, like the server
  async function pruneAnalyses(trackId) {
    const rows = (await byIndex('analyses', 'track_id', trackId)).sort((a, b) => b.version - a.version);
    for (const a of rows.slice(2)) await del('analyses', [a.track_id, a.version]);
  }

  // ------------------------------------------------------------------ which project
  async function lastProjectId() { const m = await get('meta', 'last_project'); return m ? m.value : 0; }
  async function setLast(id) { await put('meta', { key: 'last_project', value: id }); }
  async function projectFor(fields) {
    const id = unpid(fields.project_id);
    const p = id ? await get('projects', id) : null;
    if (!p) fail('Project not found', 404);
    return p;
  }
  async function trackFor(fields) {
    const t = await get('tracks', Number(fields.id));
    if (!t) fail('Track not found', 404);
    return t;
  }
  const ok = async (extra) => ({ ok: true, storage: await storage(), ...extra });

  // ------------------------------------------------------------------ GET
  async function handleGet(url) {
    const u = new URL(url, location.href);
    const q = u.searchParams;
    if (u.pathname.endsWith('/api/tracks.php')) {
      let id = unpid(q.get('project'));
      let p = id ? await get('projects', id) : null;
      if (id && !p) fail('Project not found', 404);
      if (!p) { id = await lastProjectId(); p = id ? await get('projects', id) : null; }
      if (!p) { const list = await all('projects'); p = list[0] || null; }
      if (p) await setLast(p.id);
      return { settings: await settingsOf(p), tracks: p ? await tracksOf(p.id) : [], owner: true, projects: await projectsList(), site: 'app', local: true };
    }
    if (u.pathname.endsWith('/api/admin.php')) {
      const action = q.get('action');
      if (action === 'refs') return { refs: await refsList() };
      if (action === 'analyses') {
        const p = await get('projects', unpid(q.get('project')));
        if (!p) return { analyses: [] };
        const tid = Number(q.get('track_id') || 0);
        const out = [];
        for (const t of await byIndex('tracks', 'project_id', p.id)) {
          if (tid && t.id !== tid) continue;
          for (const a of await byIndex('analyses', 'track_id', t.id)) out.push({ track_id: a.track_id, version: a.version, summary: a.summary, created: a.created });
        }
        out.sort((a, b) => a.track_id - b.track_id || a.version - b.version);
        return { analyses: out };
      }
      if (action === 'plugin') {
        // the installer is public; the link needs an account
        let download = null;
        try { download = (await (await fetch('api/plugin_download.php', { headers: { Accept: 'application/json' } })).json()).download || null; } catch (e) { /* offline */ }
        return { linked: false, linked_at: null, download, local: true };
      }
    }
    fail('Not available for projects on this device', 404);
  }

  // ------------------------------------------------------------------ POST api/admin.php
  const NOT_LOCAL = 'Projects on this device stay private to this browser: publishing, featuring and the plugin link need an account.';
  const actions = {
    async create_project(f) {
      if ((await all('projects')).length >= MAX_PROJECTS) fail('That\'s a lot of projects: delete one first');
      const id = await put('projects', {
        title: cleanTitle(f.title, 150), artist: squash(f.artist).slice(0, 100), kind: f.kind === 'ep' ? 'ep' : 'lp',
        allow_downloads: true, release_mode: false, eq_detail: 3, cover_file: null, created: now(),
      });
      await setLast(id);
      persist();
      // the landing page offers "Open my projects" from now on (site.js)
      try { localStorage.setItem('mixhog-local', '1'); } catch (e) { /* private window */ }
      return ok({ project_id: pid(id), projects: await projectsList() });
    },
    async select_project(f) {
      const p = await projectFor(f);
      await setLast(p.id);
      return ok({ project_id: pid(p.id) });
    },
    async delete_project(f) {
      const p = await projectFor(f);
      if (squash(f.confirm) !== p.title) fail('Type the project title to confirm');
      for (const t of await byIndex('tracks', 'project_id', p.id)) await removeTrack(t);
      await dropFile(p.cover_file);
      await del('projects', p.id);
      if (await lastProjectId() === p.id) await del('meta', 'last_project');
      return ok({ projects: await projectsList() });
    },
    async save_settings(f) {
      const p = await projectFor(f);
      const d = Number(f.eq_detail ?? p.eq_detail);
      Object.assign(p, {
        artist: squash(f.artist).slice(0, 100), title: cleanTitle(f.album_title, 150),
        kind: (f.kind ?? p.kind) === 'ep' ? 'ep' : 'lp',
        allow_downloads: f.allow_downloads === '1', release_mode: f.release_mode === '1',
        eq_detail: [3, 6, 12, 24].includes(d) ? d : 3,
      });
      await put('projects', p);
      return ok({ settings: await settingsOf(p), projects: await projectsList() });
    },
    async upload_cover(f) {
      const p = await projectFor(f);
      const file = f.file;
      if (!(file instanceof Blob) || !IMAGE_TYPES.includes(file.type)) fail('The cover must be a JPEG, PNG or WebP image');
      if (file.size > 8 * 1048576) fail('The cover must be under 8 MB');
      const old = p.cover_file;
      p.cover_file = await put('files', { blob: file, name: file.name || 'cover', size: file.size, kind: 'cover', created: now() });
      await put('projects', p);
      await dropFile(old);
      return ok({ settings: await settingsOf(p) });
    },
    async remove_cover(f) {
      const p = await projectFor(f);
      const old = p.cover_file;
      p.cover_file = null;
      await put('projects', p);
      await dropFile(old);
      return ok({ settings: await settingsOf(p) });
    },

    async add_track(f) {
      const p = await projectFor(f);
      const title = cleanTitle(f.title);
      const file = await claim(f.upload_id, 'track');
      const pos = (await byIndex('tracks', 'project_id', p.id)).reduce((m, t) => Math.max(m, t.position), 0) + 1;
      await put('tracks', {
        project_id: p.id, position: pos, title, file_id: file.id, original_name: file.name.slice(0, 255), file_size: file.size,
        duration: cleanDuration(f.duration), version: 1, bounce: cleanBounce(f.bounce), lyrics: null,
        waveform: cleanWaveform(f.waveform), updated: now(),
      });
      persist();
      return ok({ tracks: await tracksOf(p.id) });
    },
    async replace_file(f) {
      const t = await trackFor(f);
      const file = await claim(f.upload_id, 'track');
      const old = t.file_id;
      Object.assign(t, {
        file_id: file.id, original_name: file.name.slice(0, 255), file_size: file.size, duration: cleanDuration(f.duration),
        waveform: cleanWaveform(f.waveform), version: t.version + 1, bounce: cleanBounce(f.bounce), updated: now(),
      });
      await put('tracks', t);
      await dropFile(old);
      await pruneAnalyses(t.id);
      return ok({ tracks: await tracksOf(t.project_id) });
    },
    async set_bounce(f) {
      const t = await trackFor(f);
      t.bounce = cleanBounce(f.bounce);
      await put('tracks', t);
      return ok({ tracks: await tracksOf(t.project_id) });
    },
    async rename_track(f) {
      const t = await trackFor(f);
      t.title = cleanTitle(f.title);
      await put('tracks', t);
      return ok({ tracks: await tracksOf(t.project_id) });
    },
    async delete_track(f) {
      const t = await trackFor(f);
      await removeTrack(t);
      await renumber(t.project_id);
      return ok({ tracks: await tracksOf(t.project_id) });
    },
    async reorder(f) {
      const p = await projectFor(f);
      let ids;
      try { ids = JSON.parse(f.ids || '[]'); } catch (e) { fail('Bad order'); }
      if (!Array.isArray(ids)) fail('Bad order');
      ids = [...new Set(ids.map(Number))];
      const rows = await byIndex('tracks', 'project_id', p.id);
      const have = rows.map((t) => t.id).sort((a, b) => a - b).join(',');
      if ([...ids].sort((a, b) => a - b).join(',') !== have) fail('Track list changed, reload the page', 409);
      for (const t of rows) { const pos = ids.indexOf(t.id) + 1; if (t.position !== pos) { t.position = pos; await put('tracks', t); } }
      return ok({ tracks: await tracksOf(p.id) });
    },
    async save_analysis(f) {
      const t = await trackFor(f);
      const version = Number(f.version || 0);
      if (!(version >= 1 && version <= t.version)) fail('Bad version');
      let summary;
      try { summary = JSON.parse(f.summary || ''); } catch (e) { fail('Bad analysis data'); }
      if (!summary || typeof summary !== 'object' || String(f.summary).length > 200000) fail('Bad analysis data');
      await put('analyses', { track_id: t.id, version, summary, created: now() });
      await pruneAnalyses(t.id);
      return ok();
    },
    async save_waveform(f) {
      const t = await trackFor(f);
      if (Number(f.version || 0) !== t.version) fail('Track changed, waveform skipped', 409);
      const wf = cleanWaveform(f.waveform);
      if (!wf) fail('Bad waveform data');
      t.waveform = wf;
      await put('tracks', t);
      return ok({ tracks: await tracksOf(t.project_id) });
    },
    async save_lyrics(f) {
      const t = await trackFor(f);
      const lyrics = String(f.lyrics || '').replace(/\r\n?/g, '\n').trim();
      if (lyrics.length > 20000) fail('Lyrics are too long');
      t.lyrics = lyrics || null;
      await put('tracks', t);
      return ok({ tracks: await tracksOf(t.project_id) });
    },

    async add_ref(f) {
      const title = cleanTitle(f.title);
      const file = await claim(f.upload_id, 'ref');
      await put('refs', { title, file_id: file.id, original_name: file.name.slice(0, 255), file_size: file.size, added: now() });
      persist();
      return ok({ refs: await refsList() });
    },
    async delete_ref(f) {
      const r = await get('refs', Number(f.id));
      if (!r) fail('Reference not found', 404);
      await del('refs', r.id);
      await dropFile(r.file_id);
      return ok({ refs: await refsList() });
    },
  };
  for (const a of ['request_publish', 'unpublish', 'set_featured', 'publish_requests', 'review_publish', 'plugin_token', 'plugin_unlink']) {
    actions[a] = async () => fail(NOT_LOCAL, 403);
  }
  async function removeTrack(t) {
    for (const a of await byIndex('analyses', 'track_id', t.id)) await del('analyses', [a.track_id, a.version]);
    await del('tracks', t.id);
    await dropFile(t.file_id);
  }

  // ------------------------------------------------------------------ public API (app.js)
  // Stores a file for a following add_track / replace_file / add_ref (the upload_id).
  // device = for a free account (the id comes back as "dev:<n>" for app.js to bind after the server call)
  async function putUpload(file, kind, replaceId, device) {
    const e = ext(file.name);
    if (!['mp3', 'flac'].includes(e)) fail('Only MP3 and FLAC can be stored (WAV is converted to FLAC first)');
    if (file.size <= 0 || file.size > MAX_TRACK_MB * 1048576) fail(`File must be under ${MAX_TRACK_MB} MB`);
    let free = 0;
    if (kind === 'track' && replaceId) {
      const t = await get(device ? 'device' : 'tracks', device ? ['track', Number(replaceId)] : Number(replaceId));
      free = t ? (device ? t.size : t.file_size) : 0;
    }
    await checkSpace(file.size, free);
    // uploads nobody claimed (a closed tab mid-upload) are cleared on the next one
    const day = Date.now() - 86400000;
    for (const old of await all('files')) if (old.kind === 'upload' && Date.parse(old.created.replace(' ', 'T')) < day) await dropFile(old.id);
    const id = await put('files', { blob: file, name: file.name, size: file.size, kind: 'upload', created: now() });
    if (device) persist();
    return (device ? 'dev:' : '') + id;
  }

  // ------------------------------------------------------------------ device audio (free accounts)
  const devUrls = new Map(); // "kind:id" -> { version, url }
  const devKey = (kind, id) => kind + ':' + id;
  function forgetUrl(kind, id) {
    const k = devKey(kind, id), u = devUrls.get(k);
    if (u) { URL.revokeObjectURL(u.url); devUrls.delete(k); }
  }
  async function devUpload(uploadId) {
    const f = await get('files', Number(String(uploadId).replace(/^dev:/, '')));
    if (!f || f.kind !== 'upload') fail('Upload not found: start again', 404);
    return f;
  }
  // name and size for the server (it stores only those)
  async function deviceUploadInfo(uploadId) { const f = await devUpload(uploadId); return { name: f.name, size: f.size }; }
  // after the server saved the row: keep the file under the server's id
  async function bindDevice(uploadId, kind, id, version) {
    const f = await devUpload(uploadId);
    forgetUrl(kind, id);
    await put('device', { kind, id: Number(id), version: Number(version) || 1, blob: f.blob, name: f.name, size: f.size, created: now() });
    await del('files', f.id);
  }
  // add the audio of a track / reference that was added on another device (the server isn't told)
  async function attachDevice(file, kind, id, version) {
    if (!['mp3', 'flac'].includes(ext(file.name))) fail('Only MP3 and FLAC can be stored (WAV is converted to FLAC first)');
    const old = await get('device', [kind, Number(id)]);
    await checkSpace(file.size, old ? old.size : 0);
    forgetUrl(kind, id);
    await put('device', { kind, id: Number(id), version: Number(version) || 1, blob: file, name: file.name, size: file.size, created: now() });
    persist();
  }
  // a device track's audio as a File (moving its project to the cloud), or null if it isn't here
  async function deviceFile(kind, id) {
    const f = await get('device', [kind, Number(id)]);
    return f ? new File([f.blob], f.name, { type: f.blob.type }) : null;
  }
  async function dropDevice(kind, id) { forgetUrl(kind, id); await del('device', [kind, Number(id)]); }
  // the account was deleted: its audio goes too
  async function clearDevice() {
    for (const k of [...devUrls.keys()]) { URL.revokeObjectURL(devUrls.get(k).url); devUrls.delete(k); }
    await run('device', 'readwrite', (s) => s.clear());
  }
  async function deviceUrl(kind, id, version) {
    const k = devKey(kind, id);
    const c = devUrls.get(k);
    if (c && c.version === version) return c.url;
    const f = await get('device', [kind, Number(id)]);
    if (!f || f.version !== version) return null; // not on this device, or an older bounce
    forgetUrl(kind, id);
    const url = URL.createObjectURL(f.blob);
    devUrls.set(k, { version, url });
    return url;
  }
  // a server response: give its device tracks / references this browser's copy (url null = not here)
  async function fillDevice(d) {
    if (!d) return d;
    for (const t of d.tracks || []) if (t.device) t.url = await deviceUrl('track', t.id, t.version);
    for (const r of d.refs || []) if (r.device) r.url = await deviceUrl('ref', r.id, 1);
    return d;
  }
  async function handle(method, url, fields = {}) {
    if (method === 'GET') return handleGet(url);
    const path = new URL(url, location.href).pathname;
    if (!path.endsWith('/api/admin.php')) fail('Not available for projects on this device', 404);
    const fn = Object.prototype.hasOwnProperty.call(actions, fields.action) ? actions[fields.action] : null;
    if (!fn) fail('Unknown action');
    return fn(fields);
  }
  // only these endpoints are answered here; everything else (published projects, accounts) is the server's
  const handles = (url) => /\/api\/(tracks|admin|upload)\.php$/.test(new URL(url, location.href).pathname);

  window.JAMBI_LOCAL = {
    handle, handles, putUpload, storage, isLocalId: (v) => unpid(v) > 0,
    deviceUploadInfo, bindDevice, attachDevice, dropDevice, fillDevice, clearDevice, deviceFile,
  };
})();
