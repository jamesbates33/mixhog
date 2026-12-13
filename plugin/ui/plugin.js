/* MixHog: plugin page. The measuring, report and charts are the site's own code
   (bands.js, report.js, live.js, analysis-worker.js); this file wires them to the plugin. */
(() => {
  'use strict';
  const J = window.JAMBI;
  const { $, $$, h, fmt, fmtTime, loadColors } = J.ui;

  // ======================================================================= native bridge
  // JUCE WebBrowserComponent protocol: emit "__juce__invoke", answer arrives as "__juce__complete".
  const JB = window.__JUCE__ && window.__JUCE__.backend;
  const NATIVE = !!(JB && window.__JUCE__.initialisationData && window.__JUCE__.initialisationData.__juce__functions.length);
  const pending = new Map();
  let callId = 0;
  if (NATIVE) {
    JB.addEventListener('__juce__complete', ({ promiseId, result }) => {
      const p = pending.get(promiseId);
      if (p) { pending.delete(promiseId); p(result); }
    });
  }
  function call(name, ...params) {
    if (!NATIVE) return mock(name, params);
    return new Promise((resolve) => {
      const id = callId++;
      pending.set(id, resolve);
      JB.emitEvent('__juce__invoke', { name, params, resultId: id });
    });
  }

  // ======================================================================= settings
  const S = { detail: 3, showTarget: true, target: 'altrock', genre: 'altrock', refOverlay: true, loudMatch: true, tab: 'live', hidden: [] }; // every instance
  const P = { slot: '', capture: null, reportSrc: 'mix', overlap: {} }; // this project (each instance: its own roles)
  let saveT1, saveT2;
  const saveSettings = () => { clearTimeout(saveT1); saveT1 = setTimeout(() => call('saveSettings', JSON.stringify(S)), 300); };
  const saveProject = () => { clearTimeout(saveT2); saveT2 = setTimeout(() => call('saveProject', JSON.stringify(P)), 300); };

  const st = {
    f: null, monitor: 'mix', linked: false, site: '',
    capR: null, refR: null, refKey: '', refInfo: null, refBusy: false,
    liveMixI: NaN, refGain: 1,
    tracks: [], saved: new Map(), refs: [], albumErr: '',
    scopeL: new Float32Array(2048), scopeR: new Float32Array(2048),
  };

  let toastT;
  function toast(msg, err = false) {
    const t = $('#toast');
    t.textContent = msg; t.className = 'toast show' + (err ? ' error' : '');
    clearTimeout(toastT); toastT = setTimeout(() => { t.className = 'toast'; }, err ? 5000 : 2600);
  }

  // ======================================================================= shared report + meters
  function targetCurve() {
    if (S.target === 'ref' && st.refR) return { db: st.refR.bands.map((b) => b.total), tol: J.TOLERANCE.map((t) => Math.max(2, t - 0.5)), label: 'reference', ref: st.refR };
    return J.genreTarget(J.isGenre(S.target) ? S.target : S.genre);
  }
  const detail = () => (J.DETAILS.includes(Number(S.detail)) ? Number(S.detail) : 3);
  const R = J.makeReport({ targetCurve, detail });
  const Lv = J.makeLive({
    R, targetCurve, detail,
    playing: () => !!(st.f && st.f.playing),
    msView: () => false,
    showTarget: () => S.showTarget,
  });

  // ======================================================================= analysis worker
  // Built from the site's worker source in a blob, so it runs the same code here.
  let worker = null, jobN = 0;
  const jobs = new Map();
  async function getWorker() {
    if (worker) return worker;
    const [b, w] = await Promise.all([fetch('bands.js').then((r) => r.text()), fetch('analysis-worker.js').then((r) => r.text())]);
    const src = b + '\n' + w.replace(/^importScripts\([^\n]*\n/m, '');
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    worker.onmessage = (e) => {
      const j = jobs.get(e.data.id);
      if (!j) return;
      if (e.data.progress != null && !e.data.result) { if (j.onP) j.onP(e.data.progress); return; }
      jobs.delete(e.data.id);
      if (e.data.error) j.rej(new Error(e.data.error)); else j.res(e.data.result);
    };
    return worker;
  }
  async function analyseFrom(name, onP) {
    const meta = await fetch(name + '.json').then((r) => r.json());
    if (!meta.frames) throw new Error('nothing recorded');
    const buf = await fetch(name + '.bin').then((r) => r.arrayBuffer());
    const n = meta.frames;
    const L = new Float32Array(buf.slice(0, n * 4)), Rr = new Float32Array(buf.slice(n * 4, n * 8));
    const w = await getWorker();
    const id = ++jobN;
    return new Promise((res, rej) => {
      jobs.set(id, { res, rej, onP });
      w.postMessage({ id, type: 'full', sampleRate: meta.sampleRate, channels: [L, Rr] }, [L.buffer, Rr.buffer]);
    });
  }

  // ======================================================================= frame loop
  function decodeF32(b64) {
    if (!b64) return new Float32Array(0);
    const bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Float32Array(u8.buffer);
  }
  let busy = false, lastF = performance.now();
  async function poll() {
    if (busy) return;
    busy = true;
    try { onFrame(await call('frame', S.tab === 'live', S.tab === 'overlap')); }
    catch (e) { console.error(e); }
    finally { busy = false; }
  }
  function onFrame(f) {
    if (!f) return;
    const now = performance.now(), dt = Math.min(0.1, (now - lastF) / 1000);
    lastF = now;
    st.f = f;
    (f.segs || []).forEach((s) => Lv.meters.onSegment(s.slice(0, 7), !!s[7]));
    const mid = decodeF32(f.mid), side = decodeF32(f.side);
    if (mid.length) Lv.update(mid, side, f.binHz, dt, !!f.playing);
    if (f.scopeL) { st.scopeL = decodeF32(f.scopeL); st.scopeR = decodeF32(f.scopeR); }
    if (f.sc && ov) {
      ov.status(f.sc);
      if (f.ovA) ov.update(decodeF32(f.ovA), decodeF32(f.ovB), f.binHz, dt, !!f.playing);
    }
    if (st.monitor === 'mix' && isFinite(Lv.meters.integrated)) st.liveMixI = Lv.meters.integrated;
    updateCapture(f.capture);
    updateRef(f.ref);
    updateNow(f);
  }

  let lastReadout = 0, lastMatch = 0, lastBandMatch = 0;
  function loop(t) {
    poll();
    Lv.drawEQ($('#eq'), {
      showTarget: S.showTarget,
      match: st.matchM,
      solo: st.soloRuns,
      overlay: S.refOverlay && st.refR ? [{ spec: R.specOf(st.refR), color: COLORS().side, label: '··· reference' }] : [],
    });
    if (S.tab === 'live') {
      Lv.drawScope($('#scope'), st.scopeL, st.scopeR);
      if (t - lastReadout > 100) { lastReadout = t; Lv.updateReadouts(); Lv.drawLufsHist($('#lufs-hist')); }
    }
    if (t - lastMatch > 500) { lastMatch = t; applyMatch(); }
    if (st.matchZone && t - lastBandMatch > 1000) { lastBandMatch = t; updateBandMatch(); }
    requestAnimationFrame(loop);
  }
  const COLORS = () => J.ui.COLORS;

  function updateNow(f) {
    const r = f.ref || {};
    $('#now-title').textContent = st.source ? `Monitoring: ${st.source}` : st.monitor === 'ref' ? `Listening: reference · ${r.name || ''}` : 'Listening: your mix';
    const bits = [`${(f.rate / 1000).toFixed(1)} kHz`];
    if (f.transport) bits.push(f.playing ? `playing ${fmtTime(f.time)}` : 'stopped');
    $('#now-meta').textContent = bits.join(' · ');
  }

  // ======================================================================= A/B + listen
  function setMonitor(v) {
    if (v === 'ref' && !(st.refInfo && st.refInfo.state === 'ready')) { toast('Load a reference first (Reference tab)'); return; }
    if (v === st.monitor) return;
    st.monitor = v;
    call('setMonitor', v);
    Lv.meters.reset(); Lv.reset();
    $$('#ab-switch button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
  }
  function segControl(sel, onPick) {
    $(sel).addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled) return;
      $$(sel + ' button').forEach((x) => x.classList.toggle('on', x === b));
      onPick(b.dataset.v);
    });
  }
  function setSeg(sel, v) { $$(sel + ' button').forEach((x) => x.classList.toggle('on', x.dataset.v === v)); }

  // ======================================================================= capture
  let capKey = '';
  function updateCapture(c) {
    if (!c) return;
    const key = c.state + '|' + Math.floor(c.seconds) + '|' + c.overflow;
    if (key === capKey) return;
    capKey = key;
    const bar = $('#cap-bar'), main = $('#cap-main');
    bar.className = 'cap ' + c.state;
    const dur = fmtTime(c.seconds);
    const text = { idle: 'Capture off', armed: 'Armed: press play', recording: `REC ${dur}`, done: `Captured ${dur}` }[c.state];
    $('#cap-text').textContent = text + (c.overflow ? ' (gaps!)' : '');
    main.textContent = { idle: 'Arm capture', armed: 'Cancel', recording: 'Stop', done: 'Analyse' }[c.state];
    main.className = 'btn small' + (c.state === 'idle' || c.state === 'done' ? ' primary' : '');
    $('#cap-arm').disabled = c.state === 'armed' || c.state === 'recording';
    $('#cap-start').disabled = c.state === 'recording';
    $('#cap-stop').disabled = !(c.state === 'armed' || c.state === 'recording');
    $('#cap-analyse').disabled = !(c.state === 'done' || (c.state === 'recording' && c.seconds > 3));
    $('#cap-clear').disabled = c.state === 'idle' && c.seconds === 0;
    $('#cap-status').textContent = c.state === 'idle' ? '' : `${text}${c.overflow ? ' · the plugin fell behind, some audio is missing' : ''}`;
  }
  async function capture(cmd) { updateCapture(await call('capture', cmd)); }
  let analysing = false;
  async function analyseCapture() {
    if (analysing) return;
    if (st.f && st.f.capture.state === 'recording') await capture('stop');
    analysing = true;
    const pr = $('#an-progress');
    pr.hidden = false;
    const btn = $('#cap-analyse');
    btn.disabled = true; btn.textContent = 'Analysing…';
    try {
      const r = await analyseFrom('capture', (p) => { pr.firstElementChild.style.width = (p * 100).toFixed(0) + '%'; });
      if (r.duration < 3) throw new Error('capture is too short (play at least a few seconds)');
      st.capR = r;
      P.capture = Object.assign(R.summarize(r), { capturedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') });
      P.reportSrc = 'mix';
      saveProject();
      showTab('report');
      renderReportFor();
      renderAlbum();
    } catch (e) {
      toast('Analysis failed: ' + e.message, true);
    } finally {
      analysing = false; pr.hidden = true; pr.firstElementChild.style.width = '0';
      btn.textContent = 'Analyse'; capKey = '';
    }
  }

  // ======================================================================= reference
  let refKeyShown = '';
  function updateRef(r) {
    if (!r) return;
    st.refInfo = r;
    const ready = r.state === 'ready';
    const key = [r.state, r.path, r.duration, r.error, r.mode].join('|');
    if (key !== refKeyShown) {
      refKeyShown = key;
      $('#ab-switch [data-v="ref"]').disabled = !ready;
      $('#ref-clear').hidden = r.state === 'empty';
      $('#ref-controls').hidden = !ready;
      setSeg('#ref-mode', r.mode);
      $('#ref-offset').value = String(r.offset);
      $('#ref-offset-box').hidden = r.mode !== 'sync';
      $('#ref-seek-box').hidden = r.mode !== 'free';
      $('#ref-mode-hint').textContent = r.mode === 'sync'
        ? 'Plays at the same song position as your DAW (plus the offset). Silent while the DAW is stopped.'
        : 'Runs on its own while your DAW plays or while B is on, and loops. Drag below to move.';
      $('#ref-dur').textContent = fmtTime(r.duration);
      if (r.state === 'loading') $('#ref-status').textContent = 'Loading…';
      else if (r.state === 'failed') $('#ref-status').textContent = 'Could not load: ' + r.error;
      else if (r.state === 'empty') $('#ref-status').textContent = 'No reference loaded.';
      if (!ready) {
        if (st.monitor === 'ref') setMonitor('mix');
        if (r.state !== 'loading') { st.refR = null; st.refKey = ''; refOptions(); }
      }
    }
    if (ready) {
      const k = r.path + '|' + r.duration;
      if (k !== st.refKey && !st.refBusy) analyseRef(k, r);
      if (r.mode === 'free') {
        $('#ref-cur').textContent = fmtTime(Math.max(0, r.pos));
        const seek = $('#ref-seek');
        if (document.activeElement !== seek && r.duration > 0) { seek.value = String(Math.round(1000 * r.pos / r.duration)); seek.style.setProperty('--pct', (seek.value / 10) + '%'); }
      }
    }
  }
  async function analyseRef(key, r) {
    st.refBusy = true; st.refKey = key; st.refR = null;
    refOptions();
    $('#ref-status').textContent = `“${r.name}” loaded. Measuring it…`;
    try {
      const res = await analyseFrom('ref', (p) => { $('#ref-status').textContent = `“${r.name}” loaded. Measuring it… ${Math.round(p * 100)}%`; });
      if (st.refKey !== key) return;
      st.refR = res;
      $('#ref-status').textContent = `“${r.name}”: ${fmt(res.integratedLufs)} LUFS, ${fmt(res.truePeakDb, 2)} dBTP, ${fmtTime(res.duration)}.`;
      refOptions();
      if (P.reportSrc === 'ref') renderReportFor();
    } catch (e) {
      $('#ref-status').textContent = 'Could not measure the reference: ' + e.message;
    } finally { st.refBusy = false; }
  }
  // the reference also works as a target curve and has its own report
  function refOptions() {
    const has = !!st.refR;
    $('#target [value="ref"]').disabled = !has;
    $('#target [value="ref"]').textContent = has ? `Reference: ${st.refInfo ? st.refInfo.name : ''}` : 'Reference (load one first)';
    $('#target').value = S.target === 'ref' && has ? 'ref' : J.isGenre(S.target) ? S.target : S.genre;
    $('#report-src [data-v="ref"]').disabled = !has;
    $('#lowend-vs').textContent = `vs ${targetCurve().label} target`;
    if (!has && P.reportSrc === 'ref') { P.reportSrc = 'mix'; setSeg('#report-src', 'mix'); renderReportFor(); }
  }
  function applyMatch() {
    if (!st.refInfo || st.refInfo.state !== 'ready') return;
    const refI = st.refR ? st.refR.integratedLufs : NaN;
    let mixI = NaN, from = '';
    if (st.capR && isFinite(st.capR.integratedLufs)) { mixI = st.capR.integratedLufs; from = 'from your capture'; }
    else if (isFinite(st.liveMixI)) { mixI = st.liveMixI; from = 'measured live'; }
    let g = 1, msg;
    if (!S.loudMatch) msg = 'Off: the reference plays at its own level.';
    else if (!isFinite(refI)) msg = 'Measuring the reference…';
    else if (!isFinite(mixI)) msg = `The reference is ${fmt(refI)} LUFS. Play your mix (A) for a few seconds so it can be matched.`;
    else {
      const d = refI - mixI;
      g = Math.pow(10, -d / 20);
      msg = `Reference ${fmt(refI)} LUFS, your mix ${fmt(mixI)} LUFS (${from}). The reference is turned ${d > 0 ? 'down' : 'up'} ${fmt(Math.abs(d))} dB.`;
    }
    $('#match-status').textContent = msg;
    if (Math.abs(g - st.refGain) > 1e-3) { st.refGain = g; call('setRefGain', g); }
  }

  async function loadRefFile() {
    const r = await call('chooseRef');
    if (r && r.error) toast('Could not load: ' + r.error, true);
  }
  async function loadLinkedRef(ref, btn) {
    btn.disabled = true; btn.textContent = 'Downloading…';
    try {
      const r = await call('loadLinkedRef', ref.id, ref.format, ref.title);
      if (r && r.error) throw new Error(r.error);
    } catch (e) { toast('Could not load: ' + e.message, true); }
    finally { btn.disabled = false; btn.textContent = 'Load'; }
  }
  function renderRefList() {
    const box = $('#ref-linked');
    box.hidden = !st.linked || !st.refs.length;
    const ul = $('#ref-list');
    ul.innerHTML = '';
    st.refs.forEach((ref) => {
      const b = h('button', { class: 'btn small', text: 'Load', onclick: () => loadLinkedRef(ref, b) });
      ul.append(h('li', null, h('span', { text: ref.title || ref.file }), h('small', { text: (ref.format || '').toUpperCase() }), b));
    });
  }

  // ======================================================================= report
  const latestSaved = (trackId) => { const l = st.saved.get(Number(trackId)) || []; return l.length ? l[l.length - 1] : null; };
  function renderReportFor() {
    const box = $('#report');
    setSeg('#report-src', P.reportSrc);
    if (P.reportSrc === 'ref' && st.refR) {
      R.renderReport(st.refR, box, { lossy: /\.mp3$/i.test(st.refInfo ? st.refInfo.path : '') ? 'MP3' : '', note: `Reference “${st.refInfo ? st.refInfo.name : ''}”, measured from the decoded file the same way the site measures references.` });
      return;
    }
    if (st.capR) {
      const prev = P.slot ? latestSaved(P.slot) : null;
      R.renderReport(st.capR, box, {
        prev,
        note: 'Measured from the capture of your master bus (lossless), with the same analysis as the website. The uploaded MP3 reads a little differently: encoding raises true peak by a few tenths of a dB, so judge the peak here.',
      });
      return;
    }
    box.innerHTML = '';
    if (P.capture) {
      box.append(h('p', { class: 'hint', text: `Last capture (${P.capture.capturedAt || 'earlier'}): ${fmt(P.capture.integratedLufs)} LUFS integrated, ${fmt(P.capture.truePeakDb, 2)} dBTP. Its numbers are kept with the project for the Album view; capture again for the full report.` }));
    } else box.append(h('p', { class: 'hint', text: 'No report yet. Capture a playthrough, then press Analyse.' }));
  }

  // ======================================================================= site link + album
  async function api(path) {
    const r = await call('api', path);
    if (!r || r.error) throw new Error(r ? r.error : 'no response');
    return r.json;
  }
  async function loadLinked() {
    renderLink();
    if (!st.linked) { st.tracks = []; st.refs = []; st.saved = new Map(); renderRefList(); fillSlots(); renderAlbum(); return; }
    st.albumErr = '';
    try {
      const [t, a, rf] = await Promise.all([api('api/tracks.php'), api('api/admin.php?action=analyses'), api('api/admin.php?action=refs')]);
      st.tracks = t.tracks || [];
      st.saved = new Map();
      (a.analyses || []).forEach((x) => { if (!st.saved.has(x.track_id)) st.saved.set(x.track_id, []); st.saved.get(x.track_id).push(x); });
      st.saved.forEach((l) => l.sort((p, q) => p.version - q.version));
      st.refs = rf.refs || [];
    } catch (e) {
      st.albumErr = e.message;
      toast('Site: ' + e.message, true);
    }
    renderRefList(); fillSlots(); renderAlbum(); renderReportFor();
  }
  function fillSlots() {
    const sel = $('#slot');
    $('#slot-row').hidden = !st.linked || !st.tracks.length;
    sel.innerHTML = '';
    sel.append(h('option', { value: '', text: 'A new song (not on the album yet)' }));
    st.tracks.forEach((t, i) => sel.append(h('option', { value: String(t.id), text: `${i + 1}. ${t.title} (now v${t.version}${t.bounce != null ? ' · bounce ' + t.bounce : ''})` })));
    sel.value = st.tracks.some((t) => String(t.id) === String(P.slot)) ? String(P.slot) : '';
  }
  function renderLink() {
    $('#link-status').textContent = st.linked ? `Linked to ${st.site}` : 'Not linked. Everything except the Album view and your site references works without it.';
    $('#link-form').hidden = st.linked;
    $('#link-done').hidden = !st.linked;
  }

  const PALETTE = ['#2dd4bf', '#a78bfa', '#fbbf24', '#f87171', '#38bdf8', '#a3e635', '#f472b6', '#fb923c', '#94a3b8', '#e879f9', '#5eead4', '#c4b5fd'];
  function shape(bands) {
    const tot = bands.map((b) => b.total);
    let s = 0, n = 0;
    J.BANDS.forEach((f, i) => { if (f >= 100 && f <= 5000 && tot[i] > -150) { s += tot[i]; n++; } });
    const m = n ? s / n : 0;
    return tot.map((v) => (v > -150 ? v - m : null));
  }
  function renderAlbum() {
    const box = $('#album-result');
    box.innerHTML = '';
    if (!st.linked) { box.append(h('p', { class: 'hint', text: 'Link the plugin to your site in Settings to compare this mix with the rest of the album.' })); return; }
    if (st.albumErr) { box.append(h('p', { class: 'hint', text: 'Could not load the album: ' + st.albumErr })); return; }
    if (!P.capture) box.append(h('p', { class: 'hint', text: 'Capture and analyse a playthrough to see this mix alongside the album. Showing the saved analyses for now.' }));
    const rows = [];
    st.tracks.forEach((t, i) => {
      const a = latestSaved(t.id);
      const isThis = P.capture && String(P.slot) === String(t.id);
      rows.push({
        id: String(t.id), color: PALETTE[i % PALETTE.length], label: `${i + 1}. ${t.title}`,
        s: isThis ? P.capture : a && a.summary, ver: isThis ? 'this mix' : a ? (a.summary.bounce != null ? `b${a.summary.bounce}` : `v${a.version}`) : '', isThis,
      });
    });
    if (P.capture && !rows.some((r) => r.isThis)) rows.push({ id: 'this', color: '#e5eeee', label: 'This mix', s: P.capture, ver: 'capture', isThis: true });
    const have = rows.filter((r) => r.s);
    if (!have.length) { box.append(h('p', { class: 'hint', text: 'No saved analyses on the site yet (Album tab on the site → Analyse).' })); return; }

    const shapes = have.map((r) => shape(r.s.bands));
    const mean = J.BANDS.map((_, i) => { const v = shapes.map((x) => x[i]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : -200; });
    const others = have.filter((r) => !r.isThis).map((r) => r.s.integratedLufs).filter((v) => v != null).sort((a, b) => a - b);
    const median = others.length ? others[Math.floor((others.length - 1) / 2)] : NaN;

    const tbody = h('tbody');
    rows.forEach((r) => {
      if (!r.s) { tbody.append(h('tr', { class: 'dim' }, h('td', { text: r.label }), h('td', { colspan: 5 + J.ZONES.length, text: 'not analysed on the site yet' }))); return; }
      const zd = R.zoneDeltas(r.s.bands, mean);
      const dl = r.s.integratedLufs - median;
      tbody.append(h('tr', { class: r.isThis ? 'this' : '' },
        h('td', null, h('i', { class: 'swatch', style: `background:${r.color}` }), r.label + (r.isThis && r.id !== 'this' ? ' · this mix' : '')),
        h('td', { class: 'mono', text: r.ver }),
        h('td', { class: 'mono' + (Math.abs(dl) > 1.5 ? ' chg' : ''), text: fmt(r.s.integratedLufs) }),
        h('td', { class: 'mono' + (r.s.truePeakDb > -1 ? ' chg' : ''), text: fmt(r.s.truePeakDb, 2) }),
        h('td', { class: 'mono', text: fmt(r.s.plr) }),
        h('td', { class: 'mono', text: fmt(r.s.lra) }),
        zd.map((z) => h('td', { class: 'mono' + (Math.abs(z.d) > 2.5 ? ' chg' : ''), text: fmt(z.d, 2, true) }))));
    });
    box.append(h('div', { class: 'table-scroll' }, h('table', { class: 'res album' },
      h('thead', null, h('tr', null, h('th', { text: 'Track' }), h('th', { text: 'Bounce', class: 'has-tip', title: J.termTip('Bounce') }), h('th', { text: 'LUFS', class: 'has-tip', title: J.termTip('Integrated') + ' (LUFS)' }), h('th', { text: 'TP', class: 'has-tip', title: J.termTip('TP') + ' This mix: the lossless capture. Other tracks: their uploaded MP3s, which read a little higher.' }), h('th', { text: 'PLR', class: 'has-tip', title: J.termTip('PLR') }), h('th', { text: 'LRA', class: 'has-tip', title: J.termTip('LRA') }), J.ZONES.map((z) => h('th', { text: z.name, title: `${z.lo}–${z.hi} Hz vs the album average` })))),
      tbody)));
    box.append(h('p', { class: 'hint', text: `Album median ${fmt(median)} LUFS (other tracks). Zone columns are each track's tone vs the album average in dB, the same as the site's Album tab, with this mix in its place.` }));

    // notes about this mix
    const me = have.find((r) => r.isThis);
    if (me && !others.length) box.append(h('p', { class: 'hint', text: 'No other analysed tracks to compare with yet. Analyse the album on the site (Album tab).' }));
    if (me && others.length) {
      const notes = [];
      const dl = me.s.integratedLufs - median;
      if (isFinite(dl) && Math.abs(dl) > 1.5) notes.push({ sev: 'warn', text: `This mix is ${fmt(Math.abs(dl))} LU ${dl > 0 ? 'louder' : 'quieter'} than the album median (${fmt(median)} LUFS).` });
      R.zoneDeltas(me.s.bands, mean).forEach((z) => { if (Math.abs(z.d) > 2.5) notes.push({ sev: 'info', text: `${z.name}: ${fmt(z.d, 2, true)} dB vs the album average.` }); });
      if (!notes.length) notes.push({ sev: 'good', text: 'This mix sits in with the album: loudness and tone are within the usual spread.' });
      box.append(h('ul', { class: 'findings', style: 'margin-top:12px' }, notes.map((n) => h('li', { class: n.sev }, h('div', { text: n.text })))));
    }

    // tone chart: same chart as the report, picked tracks only
    const hidden = new Set(S.hidden);
    const c = h('canvas', { class: 'chart' });
    let redraw = null;
    const picker = h('div', { class: 'album-pick' }, have.map((r) => {
      const chip = h('button', { type: 'button', class: 'chip' + (hidden.has(r.id) ? ' off' : '') }, h('i', { class: 'swatch', style: `background:${r.color}` }), r.isThis ? 'This mix' : r.label);
      chip.addEventListener('click', () => {
        if (hidden.has(r.id)) hidden.delete(r.id); else hidden.add(r.id);
        S.hidden = [...hidden]; saveSettings();
        chip.classList.toggle('off', hidden.has(r.id)); if (redraw) redraw();
      });
      return chip;
    }));
    box.append(h('h3', { style: 'margin-top:20px' }, 'Album tone', h('small', { text: `level-matched 100 Hz–5 kHz · ${R.DETAIL_LABEL[detail()]}` })), picker, c);
    redraw = R.chart(c, (g, w, H, dpr) => {
      const vis = have.filter((r) => !hidden.has(r.id)).sort((a, b) => (b.isThis ? 1 : 0) - (a.isThis ? 1 : 0));
      R.drawTonalCurves(vis.map((r) => ({ spec: R.specOf(r.s), color: r.color, width: r.isThis ? 3 : 1.75, dots: vis.length === 1 })))(g, w, H, dpr);
    });
  }

  // ======================================================================= tabs + controls
  function showTab(tab) {
    S.tab = tab; saveSettings();
    $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    $$('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== tab; });
    if (tab === 'album') renderAlbum();
    if (tab === 'overlap' && ov) ov.redraw();
  }

  // ======================================================================= overlap (sidechain)
  let ov = null;
  function initOverlap() {
    if (!P.overlap || typeof P.overlap !== 'object') P.overlap = {};
    ov = J.makeOverlap({ el: $('#overlap-panel'), state: P.overlap, save: saveProject, toast });
  }

  function wire() {
    $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });
    segControl('#ab-switch', (v) => setMonitor(v));
    segControl('#listen-mode', (v) => call('setListen', Number(v)).then(routed));
    $('#meter-reset').addEventListener('click', () => { Lv.meters.reset(); Lv.reset(); });

    $('#cap-main').addEventListener('click', () => {
      const s = st.f ? st.f.capture.state : 'idle';
      if (s === 'idle') capture('arm');
      else if (s === 'armed' || s === 'recording') capture('stop');
      else analyseCapture();
    });
    $('#cap-arm').addEventListener('click', () => capture('arm'));
    $('#cap-start').addEventListener('click', () => capture('start'));
    $('#cap-stop').addEventListener('click', () => capture('stop'));
    $('#cap-clear').addEventListener('click', () => capture('clear'));
    $('#cap-analyse').addEventListener('click', analyseCapture);
    $('#slot').addEventListener('change', (e) => { P.slot = e.target.value; saveProject(); renderReportFor(); renderAlbum(); });
    segControl('#report-src', (v) => { P.reportSrc = v; saveProject(); renderReportFor(); });

    $('#ref-file').addEventListener('click', loadRefFile);
    $('#ref-clear').addEventListener('click', async () => { updateRef(await call('clearRef')); });
    segControl('#ref-mode', async (v) => updateRef(await call('setRefMode', v)));
    $('#ref-offset').addEventListener('change', async (e) => updateRef(await call('setRefOffset', Number(e.target.value) || 0)));
    $('#ref-seek').addEventListener('input', (e) => { e.target.style.setProperty('--pct', (e.target.value / 10) + '%'); call('refSeek', e.target.value / 1000); });
    $('#loud-match').addEventListener('change', (e) => { S.loudMatch = e.target.checked; saveSettings(); applyMatch(); });
    $('#ref-overlay').addEventListener('change', (e) => { S.refOverlay = e.target.checked; saveSettings(); });

    $('#detail').addEventListener('change', (e) => { S.detail = Number(e.target.value); saveSettings(); renderReportFor(); renderAlbum(); });
    $('#show-target').addEventListener('change', (e) => { S.showTarget = e.target.checked; saveSettings(); });
    $('#target').addEventListener('change', (e) => {
      S.target = e.target.value;
      if (J.isGenre(S.target)) S.genre = S.target;
      saveSettings(); refOptions(); renderReportFor(); renderAlbum();
    });
    // Solo band: each band toggles (several at once), Off clears
    const soloSet = new Set();
    $('#solo-band').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const v = b.dataset.v;
      if (!v) soloSet.clear(); else if (soloSet.has(v)) soloSet.delete(v); else soloSet.add(v);
      $$('#solo-band button').forEach((x) => x.classList.toggle('on', x.dataset.v === '' ? !soloSet.size : soloSet.has(x.dataset.v)));
      st.soloRuns = J.soloRuns([...soloSet]);
      call('setSolo', st.soloRuns.flatMap((r) => [r.lo, r.hi])).then(routed);
    });
    // Match to target: each band toggles, All picks every band, Off clears
    const matchSet = new Set();
    $('#match-band').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const v = b.dataset.v;
      if (!v) matchSet.clear();
      else if (v === 'all') { if (matchSet.size === J.ZONES.length) matchSet.clear(); else J.ZONES.forEach((z) => matchSet.add(z.id)); }
      else if (matchSet.has(v)) matchSet.delete(v); else matchSet.add(v);
      const all = matchSet.size === J.ZONES.length;
      $$('#match-band button').forEach((x) => x.classList.toggle('on', x.dataset.v === '' ? !matchSet.size : x.dataset.v === 'all' ? all : !all && matchSet.has(x.dataset.v)));
      st.matchZone = matchSet.size ? J.ZONES.filter((z) => matchSet.has(z.id)).map((z) => z.id) : null;
      updateBandMatch();
    });
    $('#mon-src').addEventListener('change', (e) => setSource(e.target.value));

    $('#link-btn').addEventListener('click', async () => {
      const code = $('#link-code').value.trim();
      if (!code) { toast('Paste the link code from the site first'); return; }
      $('#link-btn').disabled = true;
      try {
        const r = await call('setLinkCode', code);
        if (r.error) throw new Error(r.error);
        st.linked = true; st.site = r.site; $('#link-code').value = '';
        toast('Linked to ' + r.site);
        await loadLinked();
      } catch (e) { toast(e.message, true); }
      finally { $('#link-btn').disabled = false; }
    });
    $('#unlink-btn').addEventListener('click', async () => { await call('unlink'); st.linked = false; loadLinked(); });
    $('#link-open').addEventListener('click', () => call('openSite', ''));
    $('#album-refresh').addEventListener('click', loadLinked);
  }

  // ======================================================================= target list
  function fillTargets() {
    const sel = $('#target');
    sel.innerHTML = '';
    J.GENRE_GROUPS.forEach((g) => sel.append(h('optgroup', { label: g }, J.GENRES.filter((x) => x.group === g).map((x) => h('option', { value: x.id, text: x.name })))));
    sel.append(h('optgroup', { label: 'Reference' }, h('option', { value: 'ref', disabled: true, text: 'Reference' })));
  }

  // ======================================================================= standalone: what to listen to
  // Either the audio device input (Options → Audio settings) or a loopback of an output device,
  // which analyses whatever the computer plays (Spotify, YouTube…).
  async function initSources() {
    $('#source-card').hidden = false;
    const r = await call('monitorSources');
    const sel = $('#mon-src');
    sel.innerHTML = '';
    sel.append(h('option', { value: '', text: 'Audio input (Options → Audio settings)' }));
    (r.sources || []).forEach((s) => sel.append(h('option', { value: s.id, text: 'Output: ' + s.name })));
    sel.value = [...sel.options].some((o) => o.value === r.current) ? r.current : '';
    showSource(r);
    if (r.error) $('#mon-src-status').textContent = r.error;
  }
  async function setSource(id) {
    $('#mon-src-status').textContent = id ? 'Connecting…' : '';
    const r = await call('setMonitorSource', id);
    Lv.meters.reset(); Lv.reset();
    if (r.error) { toast(r.error, true); $('#mon-src').value = r.current || ''; }
    showSource(r);
  }
  function showSource(r) {
    st.source = r.current ? (r.name || 'output') : '';
    st.canRoute = !!r.canRoute;
    $('#mon-src-status').textContent = r.current
      ? `Analysing everything playing on “${r.name}” (${fmt((r.rate || 0) / 1000, 1)} kHz).` + (r.canRoute
        ? ' Solo band and Mono/Side work: while one is on, the playing apps are routed through this app and straight back, so you hear the change. Off puts everything back.'
        : ' You hear it as normal; the app outputs nothing in this mode.')
      : 'Analysing the audio input chosen under Options → Audio settings.';
    document.body.classList.toggle('loopback', !!r.current);
    document.body.classList.toggle('can-route', !!r.current && !!r.canRoute);
  }
  // ---- band match preview (J.matchEq in live.js, the same filters as the site)
  function updateBandMatch() {
    const hint = $('#match-hint'), zone = st.matchZone;
    const off = (text) => { st.matchM = null; call('setMatch').then(routed); hint.hidden = !text; hint.textContent = text || ''; };
    if (!zone) return off('');
    if (st.monitor === 'ref') return off('Match is off while you listen to the reference.');
    const T = targetCurve();
    const meas = Lv.longTermDb(5);
    if (!meas) return off('Listening… play a few seconds and the match starts. Reset on the Meters tab starts it over.');
    const m = J.matchEq(meas, T, zone);
    if (!m) return off('');
    const gains = J.BANDS.map((f) => { const x = m.filters.find((y) => y.f === f); return x ? x.g : 0; });
    st.matchM = m;
    call('setMatch', gains, m.filters[0].q, m.comp).then(routed);
    const name = zone.length === J.ZONES.length ? 'Every band' : zone.map((id) => J.ZONES.find((z) => z.id === id).name).join(' + ');
    hint.hidden = false;
    hint.textContent = `${name} → ${T.label === 'reference' ? 'the reference' : T.label}: ${J.matchText(m)}. From what has played since the last reset.`;
  }

  // result of setSolo / setListen while monitoring an output (Linux routes the audio)
  function routed(r) {
    if (r && typeof r === 'object' && r.error) toast(r.error, true);
  }

  // ======================================================================= boot
  async function boot() {
    loadColors();
    wire();
    const info = await call('info');
    try { Object.assign(S, JSON.parse(info.settings || '{}')); } catch (e) { /* defaults */ }
    try { Object.assign(P, JSON.parse(info.project || '{}')); } catch (e) { /* defaults */ }
    st.linked = !!info.linked; st.site = info.site || '';
    $('#version').textContent = `MixHog ${info.version}${NATIVE ? '' : ' · browser preview'}`;
    fillTargets();
    if (!J.isGenre(S.genre)) S.genre = 'altrock';
    $('#solo-band').append(...J.SOLO_BANDS.map((b) => h('button', { 'data-v': b.id, text: b.label, title: `${b.lo}–${b.hi} Hz` })));
    $('#match-band').append(...J.ZONES.map((z) => h('button', { 'data-v': z.id, text: z.name, title: `Pull ${z.lo}–${Math.min(z.hi, 20000)} Hz onto the target` })),
      h('button', { 'data-v': 'all', text: 'All', title: 'Pull the whole spectrum onto the target' }));
    st.standalone = !!info.standalone;
    // Windows standalone: analysis only. Hearing a band needs the audio routed through the app,
    // which Windows can't do without a virtual audio driver.
    if (st.standalone && info.os === 'windows') $('.solo-row').hidden = true;
    if (st.standalone) initSources();
    // Overlap compares with a sidechain, which only exists in a DAW: the plug-in only
    if (st.standalone) { $('#tab-overlap').hidden = true; if (S.tab === 'overlap') showTab('live'); }
    $('#detail').value = String(detail());
    $('#show-target').checked = S.showTarget;
    $('#loud-match').checked = S.loudMatch;
    $('#ref-overlay').checked = S.refOverlay;
    refOptions();
    initOverlap();
    showTab(S.tab || 'live');
    renderReportFor();
    requestAnimationFrame(loop);
    loadLinked();
  }

  // ======================================================================= browser preview (no plugin)
  // Lets the page run in a normal browser for testing: synthetic meters, files from the dev server.
  const M = { t0: performance.now(), lastSeg: performance.now(), cap: 'idle', capStart: 0, ref: 'empty', mode: 'sync', offset: 0, monitor: 'mix' };
  // Overlap preview: A = a bass part (strong lows), B = guitars (low-mid/mid hump), clashing ~150-500 Hz
  function mockOverlap(binHz) {
    const n = 4096, A = new Float32Array(n), B = new Float32Array(n);
    const bump = (f, c, w) => Math.exp(-Math.pow(Math.log2(f / c) / w, 2));
    for (let k = 1; k < n; k++) {
      const f = k * binHz, j = () => 0.7 + 0.6 * Math.random();
      A[k] = 1e-6 * (20 * bump(f, 70, 1.1) + 4 * bump(f, 250, 1) + 0.8 * bump(f, 1200, 1.2)) * j();
      // guitars with too much low end (a classic clash with the bass around 150 Hz)
      B[k] = 1e-6 * (14 * bump(f, 150, 0.45) + 8 * bump(f, 400, 1.3) + 5 * bump(f, 2000, 1) + 0.6 * bump(f, 6000, 1)) * j();
    }
    const e = (x) => { const u = new Uint8Array(x.buffer); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
    return { sc: { connected: !M.noSc, level: M.noSc ? 0 : 0.4 }, ...(M.noSc ? {} : { ovA: e(A), ovB: e(B) }) };
  }
  async function mock(name, a) {
    const now = performance.now();
    switch (name) {
      case 'info': return { version: 'dev', standalone: true, settings: localStorage.getItem('jmb-s') || '{}', project: localStorage.getItem('jmb-p') || '{}', linked: !!localStorage.getItem('jmb-link'), site: location.origin + '/' };
      case 'saveSettings': localStorage.setItem('jmb-s', a[0]); return true;
      case 'saveProject': localStorage.setItem('jmb-p', a[0]); return true;
      case 'frame': {
        const n = 4096, binHz = 48000 / 8192, mid = new Float32Array(n), side = new Float32Array(n);
        for (let k = 1; k < n; k++) { const f = k * binHz; const j = 0.6 + 0.8 * Math.random(); mid[k] = 2e-4 / f * j * (f < 40 ? f / 40 : 1) * (f > 12000 ? 12000 / f : 1); side[k] = mid[k] * 0.1; }
        const segs = [];
        while (now - M.lastSeg > 100) { M.lastSeg += 100; const p = Math.pow(10, (-11 + 0.691 + Math.random() * 2) / 10) / 2; segs.push([p, p, 0.8, 1000, 1000, 850, 0.89, true]); }
        const enc = (x) => btoa(String.fromCharCode(...new Uint8Array(x.buffer)));
        const enc2 = (x) => { const u = new Uint8Array(x.buffer); let s = ''; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
        const sc = new Float32Array(2048).map(() => (Math.random() - 0.5) * 0.6);
        const secs = M.cap === 'recording' ? (now - M.capStart) / 1000 : M.cap === 'done' ? 40 : 0;
        return {
          rate: 48000, binHz, mid: enc2(mid), side: enc2(side), segs, playing: true, transport: true, time: (now - M.t0) / 1000, monitor: M.monitor, listen: 0,
          capture: { state: M.cap, seconds: secs, overflow: false },
          ref: { state: M.ref, name: M.ref === 'ready' ? 'ref' : '', path: M.ref === 'ready' ? '/mock/ref.wav' : '', duration: M.ref === 'ready' ? 40 : 0, pos: ((now - M.t0) / 1000) % 40, mode: M.mode, offset: M.offset, error: '' },
          scopeL: a[0] ? enc(sc) : undefined, scopeR: a[0] ? enc(sc.map((v) => v * 0.8)) : undefined,
          ...(a[1] ? mockOverlap(binHz) : {}),
        };
      }
      case 'capture': {
        const c = a[0];
        if (c === 'arm' || c === 'start') { M.cap = 'recording'; M.capStart = now; }
        else if (c === 'stop') M.cap = M.cap === 'recording' ? 'done' : 'idle';
        else if (c === 'clear') M.cap = 'idle';
        return { state: M.cap, seconds: M.cap === 'done' ? 40 : 0, overflow: false };
      }
      case 'chooseRef': case 'loadLinkedRef': M.ref = 'ready'; return {};
      case 'clearRef': M.ref = 'empty'; return { state: 'empty' };
      case 'monitorSources': return { sources: [{ id: 'spk', name: 'Speakers (mock)' }, { id: 'hp', name: 'Headphones (mock)' }], current: M.src || '' };
      case 'setMonitorSource': M.src = a[0]; return { current: M.src, name: M.src ? (M.src === 'spk' ? 'Speakers (mock)' : 'Headphones (mock)') : '', rate: 48000 };
      case 'setRefMode': M.mode = a[0]; return { state: M.ref, mode: M.mode, offset: M.offset, duration: 40, pos: 0, path: '/mock/ref.wav', name: 'ref' };
      case 'setRefOffset': M.offset = a[0]; return { state: M.ref, mode: M.mode, offset: M.offset, duration: 40, pos: 0, path: '/mock/ref.wav', name: 'ref' };
      case 'setMonitor': M.monitor = a[0]; return true;
      case 'setLinkCode': if (!/^(MIXHOG1|JAMBI1)\./.test(a[0])) return { error: 'That isn\'t a MixHog link code.' }; localStorage.setItem('jmb-link', a[0].split('.')[2]); return { ok: true, site: location.origin + '/' };
      case 'unlink': localStorage.removeItem('jmb-link'); return true;
      case 'api': {
        const r = await fetch('/' + a[0], { headers: { 'X-MixHog-Token': localStorage.getItem('jmb-link') || '' }, credentials: 'omit' });
        const json = await r.json().catch(() => null);
        return { status: r.status, json, error: r.ok ? '' : (json && json.error) || 'HTTP ' + r.status };
      }
      default: return true;
    }
  }

  if (NATIVE) {
    window.addEventListener('error', (e) => call('log', 'error: ' + e.message + ' @' + e.lineno));
    window.addEventListener('unhandledrejection', (e) => call('log', 'rejection: ' + (e.reason && e.reason.message || e.reason)));
  }
  // self-test for development: ?selftest in the page URL is not available in the plugin, so the
  // standalone build logs a status line a few seconds after start
  if (NATIVE) setTimeout(async () => {
    let w = 'ok';
    try { await getWorker(); } catch (e) { w = 'worker failed: ' + e.message; }
    let cap = '';
    try { cap = JSON.stringify(await fetch('capture.json').then((r) => r.json())); } catch (e) { cap = 'fetch failed: ' + e.message; }
    call('log', `status: frame=${!!st.f} rate=${st.f && st.f.rate} short=${fmt(Lv.meters.short)} worker=${w} capture.json=${cap}`);
  }, 4000);

  boot();
})();
