/* Compare: any two of a local file (WAV/FLAC/MP3, never uploaded), an uploaded album track, or a reference track.
   Full report on each, side-by-side numbers, tonal overlay, and loudness-matched A/B playback. */
(() => {
  'use strict';
  const A = window.JAMBI_APP;
  if (!A) return;
  const { h, $, fmt, fmtTime, fmtSide, clamp, toast, COLORS, chart, polyline } = A;
  const J = window.JAMBI;

  // src: { kind: 'file', file } | { kind: 'track', id } | { kind: 'ref', id }
  const blank = () => ({ src: null, name: '', url: null, own: false, r: null, el: null });
  const slots = { a: blank(), b: blank() };
  let active = 'a', match = true, seekDrag = false;

  const findTrack = (id) => A.state.tracks.find((t) => String(t.id) === String(id));
  const findRef = (id) => A.state.refs.find((r) => String(r.id) === String(id));

  function clearSlot(k) {
    const s = slots[k];
    if (s.el) { s.el.pause(); s.el.removeAttribute('src'); delete s.el.dataset.u; }
    if (s.own && s.url) URL.revokeObjectURL(s.url);
    Object.assign(s, { src: null, name: '', url: null, own: false, r: null });
  }

  function slotChanged(k) {
    const s = slots[k];
    $('#cmp-name-' + k).textContent = s.name;
    $('#cmp-drop-' + k).classList.toggle('has', !!s.src);
    const sel = $('#cmp-src-' + k);
    if (sel) sel.value = s.src && s.src.kind !== 'file' ? s.src.kind + ':' + s.src.id : '';
    $('#cmp-run').disabled = !(slots.a.src && slots.b.src);
    $('#cmp-result').innerHTML = '';
  }

  function setSource(k, src) {
    clearSlot(k);
    const s = slots[k];
    if (src.kind === 'file') {
      s.name = src.file.name; s.url = URL.createObjectURL(src.file); s.own = true;
    } else if (src.kind === 'track') {
      const i = A.state.tracks.findIndex((t) => String(t.id) === String(src.id));
      if (i < 0) { slotChanged(k); return; }
      const t = A.state.tracks[i];
      s.name = `${A.trackLabel(i)} · ${A.verLabel(t)}`; s.url = t.url;
    } else {
      const ref = findRef(src.id);
      if (!ref) { slotChanged(k); return; }
      s.name = 'Ref: ' + ref.title; // blob URL is fetched when analysing
    }
    s.src = src;
    slotChanged(k);
  }

  function setFile(k, files) {
    const f = files.find((x) => /\.(wav|flac|mp3)$/i.test(x.name));
    if (!f) { toast('Choose a .wav, .flac or .mp3 file', true); return; }
    setSource(k, { kind: 'file', file: f });
  }

  async function analyseSlot(s, onP) {
    const src = s.src;
    if (src.kind === 'file') return A.analyseArrayBuffer(await src.file.arrayBuffer(), onP);
    if (src.kind === 'track') {
      const t = findTrack(src.id);
      if (!t) throw new Error('that album track no longer exists');
      s.url = t.url;
      return A.analyseTrack(t, onP);
    }
    const ref = findRef(src.id);
    if (!ref) throw new Error('that reference no longer exists');
    s.url = await A.refBlobUrl(ref);
    return A.analyseRef(ref, onP);
  }

  const noteFor = (src) => (src.kind === 'file' ? 'Analysed locally. Nothing was uploaded.'
    : src.kind === 'track' ? 'Uploaded album track (MP3).'
      : `Reference track (${((findRef(src.id) || {}).format || 'mp3').toUpperCase()}).`);

  async function run() {
    const btn = $('#cmp-run'), pr = $('#cmp-progress'), st = $('#cmp-status');
    btn.disabled = true; pr.hidden = false;
    try {
      for (const [i, k] of ['a', 'b'].entries()) {
        const s = slots[k];
        st.textContent = `Analysing ${k.toUpperCase()}: ${s.name}…`;
        s.r = await analyseSlot(s, (p) => { pr.firstElementChild.style.width = ((i + p) * 50).toFixed(0) + '%'; });
      }
      st.textContent = 'Done';
      render();
    } catch (e) {
      st.textContent = '';
      toast('Could not analyse: ' + e.message, true);
    } finally { btn.disabled = !(slots.a.src && slots.b.src); pr.hidden = true; pr.firstElementChild.style.width = '0'; }
  }

  function el(k) {
    const s = slots[k];
    if (!s.el) { s.el = new Audio(); s.el.preload = 'auto'; }
    if (s.url && s.el.dataset.u !== s.url) { s.el.src = s.url; s.el.dataset.u = s.url; }
    A.attachMedia(s.el);
    return s.el;
  }

  function fillSelects() {
    ['a', 'b'].forEach((k) => {
      const sel = $('#cmp-src-' + k);
      if (!sel) return;
      sel.innerHTML = '';
      sel.append(h('option', { value: '', text: '…or pick an album track / reference' }));
      if (A.state.tracks.length) sel.append(h('optgroup', { label: 'Album tracks' }, A.state.tracks.map((t, i) => h('option', { value: 'track:' + t.id, text: `${A.trackLabel(i)} · ${A.verLabel(t)}` }))));
      if (A.state.refs.length) sel.append(h('optgroup', { label: 'References' }, A.state.refs.map((r) => h('option', { value: 'ref:' + r.id, text: `${r.title} (${(r.format || 'mp3').toUpperCase()})` }))));
      const s = slots[k];
      sel.value = s.src && s.src.kind !== 'file' ? s.src.kind + ':' + s.src.id : '';
    });
  }

  function applyGain() {
    const a = slots.a.r, b = slots.b.r;
    if (!slots.b.el || !slots.b.el._jGain) return;
    const g = match && a && b && isFinite(a.integratedLufs) && isFinite(b.integratedLufs) ? Math.pow(10, (a.integratedLufs - b.integratedLufs) / 20) : 1;
    slots.b.el._jGain.gain.value = g;
    if (slots.a.el && slots.a.el._jGain) slots.a.el._jGain.gain.value = 1;
  }

  async function switchTo(k, keepPlaying) {
    const from = slots[active].el, to = el(k);
    const t = from ? from.currentTime : 0;
    const wasPlaying = from && !from.paused;
    active = k;
    applyGain();
    if (isFinite(t)) to.currentTime = Math.min(t, (to.duration || t));
    if (wasPlaying || keepPlaying) { await to.play().catch(() => {}); }
    if (from && from !== to) from.pause();
    updateTransport();
  }

  function updateTransport() {
    const seg = $('#cmp-ab');
    if (!seg) return;
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === active));
    const e = slots[active].el;
    const playing = e && !e.paused;
    $('#cmp-play').textContent = playing ? '❚❚ Pause' : '▶ Play';
  }

  function tick() {
    const e = slots[active].el;
    const seek = $('#cmp-seek');
    if (seek && e && !seekDrag) {
      const d = e.duration;
      seek.value = isFinite(d) && d > 0 ? String(Math.round(e.currentTime / d * 1000)) : '0';
      seek.style.setProperty('--pct', seek.value / 10 + '%');
      $('#cmp-time').textContent = `${fmtTime(e.currentTime)} / ${fmtTime(d)}`;
    }
    requestAnimationFrame(tick);
  }

  function metricRow(label, a, b, unit, d = 2, fmtFn, thr = 0.5) {
    const f = fmtFn || ((v) => fmt(v, d));
    let delta = b - a;
    if (Math.abs(delta) < 0.5 * Math.pow(10, -d)) delta = 0;
    const tip = J.termTip(label);
    return h('tr', null, h('td', { text: label, title: tip || null, class: tip ? 'has-tip' : null }), h('td', { class: 'mono', text: f(a) + (fmtFn ? '' : unit) }), h('td', { class: 'mono', text: f(b) + (fmtFn ? '' : unit) }),
      h('td', { class: 'mono' + (Math.abs(delta) >= thr ? ' chg' : ''), text: isFinite(delta) && !fmtFn ? (delta > 0 ? '+' : '') + delta.toFixed(d) + unit : '' }));
  }

  function render() {
    const box = $('#cmp-result');
    box.innerHTML = '';
    const a = slots.a.r, b = slots.b.r;
    if (!a || !b) return;
    const nameA = slots.a.name, nameB = slots.b.name;

    // transport
    const seek = h('input', { type: 'range', min: 0, max: 1000, value: 0, id: 'cmp-seek', 'aria-label': 'Seek' });
    seek.addEventListener('input', () => { seekDrag = true; seek.style.setProperty('--pct', seek.value / 10 + '%'); });
    seek.addEventListener('change', () => { const e = el(active); if (isFinite(e.duration)) e.currentTime = seek.value / 1000 * e.duration; seekDrag = false; });
    const matchBox = h('input', { type: 'checkbox', checked: match });
    matchBox.addEventListener('change', () => { match = matchBox.checked; applyGain(); });
    const diff = b.integratedLufs - a.integratedLufs;
    box.append(h('div', { class: 'card panel' },
      h('h3', null, 'A / B listening', h('small', { text: 'Switching keeps your place in the song' })),
      h('div', { class: 'row', style: 'align-items:center' },
        h('div', { class: 'seg', id: 'cmp-ab' },
          h('button', { 'data-v': 'a', class: 'on', text: 'A', title: nameA, onclick: () => switchTo('a') }),
          h('button', { 'data-v': 'b', text: 'B', title: nameB, onclick: () => switchTo('b') })),
        h('button', { class: 'btn primary', id: 'cmp-play', type: 'button', text: '▶ Play', onclick: async () => {
          const e = el(active); applyGain();
          if (e.paused) { if (A.engine.ctx.state === 'suspended') await A.engine.ctx.resume(); await e.play().catch(() => {}); } else e.pause();
          updateTransport();
        } }),
        h('label', { class: 'switch' }, matchBox, 'Loudness match'),
        h('span', { class: 'mono hint', id: 'cmp-time', style: 'margin:0' })),
      h('div', { class: 'seek-row' }, seek),
      h('p', { class: 'hint', text: isFinite(diff) ? `B is ${fmt(Math.abs(diff))} LU ${diff > 0 ? 'louder' : 'quieter'} than A. With matching on, B is turned ${diff > 0 ? 'down' : 'up'} to A's level.` : '' })));

    // numbers
    box.append(h('div', { class: 'card panel' },
      h('h3', null, 'Side by side'),
      h('table', { class: 'res cmp' },
        h('thead', null, h('tr', null, h('th', { text: 'Metric' }), h('th', { text: 'A · ' + nameA }), h('th', { text: 'B · ' + nameB }), h('th', { text: 'B − A' }))),
        h('tbody', null,
          metricRow('Integrated', a.integratedLufs, b.integratedLufs, ' LUFS'),
          metricRow('True peak', a.truePeakDb, b.truePeakDb, ' dBTP', 2, null, 0.05),
          metricRow('Max short-term', a.maxShortTerm, b.maxShortTerm, ' LUFS'),
          metricRow('Loudness range', a.lra, b.lra, ' LU'),
          metricRow('PLR', a.plr, b.plr, ' dB'),
          metricRow('Crest factor', a.crestDb, b.crestDb, ' dB'),
          metricRow('Correlation', a.correlation, b.correlation, '', 2, null, 0.05),
          metricRow('Low-end side (<120 Hz)', a.lowSideDb, b.lowSideDb, ' dB', 2, fmtSide),
          metricRow('Clipping', a.overs || a.clipEvents, b.overs || b.clipEvents, '', 0, (v) => String(v)),
        ))));

    // tonal
    const zones = A.zoneDeltas(b.bands, a.bands.map((x) => x.total));
    const tc = h('canvas', { class: 'chart' }), dc = h('canvas', { class: 'chart short' });
    box.append(h('div', { class: 'card panel' },
      h('h3', null, 'Tonal difference', h('small', { text: `B aligned to A’s level (100 Hz–5 kHz), so you see shape, not volume · ${A.DETAIL_LABEL[A.detail()]}` })),
      h('div', { class: 'platforms' }, zones.map((z) => h('span', { class: 'chip' + (Math.abs(z.d) >= 1 ? ' chg' : '') }, z.name + ' ', h('b', { text: isFinite(z.d) ? (z.d > 0 ? '+' : '') + z.d.toFixed(2) + ' dB' : '–' })))),
      tc, dc,
      h('div', { class: 'legend' }, h('span', null, h('i', { style: `background:${COLORS.teal}` }), 'A'), h('span', null, h('i', { style: `background:${COLORS.side}` }), 'B'), h('span', null, h('i', { style: `background:${COLORS.warn}` }), 'B − A per band'))));
    const sa = A.specOf(a), sb = A.specOf(b);
    chart(tc, A.drawTonalCurves([{ spec: sa, color: COLORS.teal, width: 2.5 }, { spec: sb, color: COLORS.side, width: 2.5 }], { target: false }));
    const off = A.matchOffset(sa.f, sa.total, sb.f, sb.total);
    const idx = sa.f.map((_, i) => i).filter((i) => sa.f[i] <= 16000 && sa.total[i] > -150);
    chart(dc, (g, w, H, dpr) => {
      const x0 = 34 * dpr, x1 = w - 10 * dpr, yt = 6 * dpr, yb = H - 6 * dpr;
      const y = (d) => yt + (yb - yt) * (1 - clamp((d + 6) / 12, 0, 1));
      A.dbAxis(g, y, -6, 6, 3, x0, x1, dpr);
      const bw = Math.max(1, Math.min(6 * dpr, (x1 - x0) / idx.length * 0.6));
      idx.forEach((i) => {
        const bv = J.interpLog(sb.f, sb.total, sa.f[i]);
        if (bv <= -150) return;
        const d = bv + off - sa.total[i];
        const xx = A.LOGX(sa.f[i], x0, x1);
        g.fillStyle = Math.abs(d) >= 1.5 ? COLORS.warn : 'rgba(251,191,36,0.45)';
        g.fillRect(xx - bw / 2, Math.min(y(0), y(d)), bw, Math.abs(y(d) - y(0)));
      });
    });

    // full reports
    ['a', 'b'].forEach((k) => {
      const s = slots[k];
      const holder = h('div');
      const det = h('details', { class: 'card panel report-details' }, h('summary', null, `Full report · ${k.toUpperCase()} · ${s.name}`), holder);
      box.append(det);
      A.renderReport(s.r, holder, {
        media: () => (active === k ? slots[k].el : null),
        onSeek: async (frac) => { await switchTo(k, true); const e = el(k); e.currentTime = frac * s.r.duration; },
        note: noteFor(s.src),
      });
    });
    updateTransport();
  }

  // file input + drag-and-drop onto its label
  function wireDrop(label, input, onFiles) {
    input.addEventListener('change', () => { onFiles([...input.files]); input.value = ''; });
    label.addEventListener('dragover', (e) => { e.preventDefault(); label.classList.add('over'); });
    label.addEventListener('dragleave', () => label.classList.remove('over'));
    label.addEventListener('drop', (e) => { e.preventDefault(); label.classList.remove('over'); onFiles([...e.dataTransfer.files]); });
  }

  let wired = false;
  document.addEventListener('jambi:admin', () => {
    if (wired) return;
    wired = true;
    ['a', 'b'].forEach((k) => {
      wireDrop($('#cmp-drop-' + k), $('#cmp-file-' + k), (files) => setFile(k, files));
      $('#cmp-src-' + k).addEventListener('change', (e) => {
        const v = e.target.value;
        if (!v) { if (slots[k].src && slots[k].src.kind !== 'file') { clearSlot(k); slotChanged(k); } return; }
        const [kind, id] = v.split(':');
        setSource(k, { kind, id });
      });
    });
    fillSelects();
    // keep pickers current; drop picks whose track/ref was deleted, refresh labels after uploads
    ['jambi:tracks', 'jambi:refs'].forEach((ev) => document.addEventListener(ev, () => {
      ['a', 'b'].forEach((k) => {
        const src = slots[k].src;
        if (!src || src.kind === 'file') return;
        const gone = src.kind === 'track' ? !findTrack(src.id) : !findRef(src.id);
        if (gone) { clearSlot(k); slotChanged(k); }
        else if (src.kind === 'track' && slots[k].url !== findTrack(src.id).url) setSource(k, src); // new upload: re-analyse
      });
      fillSelects();
    }));
    $('#cmp-run').addEventListener('click', run);
    document.addEventListener('jambi:target', () => { if (slots.a.r && slots.b.r) render(); });
    ['play', 'pause'].forEach((ev) => document.addEventListener(ev, updateTransport, true));
    requestAnimationFrame(tick);
  });

  // Called from the analysis panel / References tab: load two sources and run straight away.
  A.compareWith = (a, b) => {
    setSource('a', a); setSource('b', b);
    if (slots.a.src && slots.b.src) run();
  };
})();
