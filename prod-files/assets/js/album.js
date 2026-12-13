/* Album consistency: every track's saved analysis side by side, compared with the album average. */
(() => {
  'use strict';
  const A = window.JAMBI_APP;
  if (!A) return;
  const { h, $, fmt, clamp, toast, COLORS, chart, polyline } = A;
  const J = window.JAMBI;
  const PALETTE = ['#2dd4bf', '#a78bfa', '#fbbf24', '#f87171', '#38bdf8', '#a3e635', '#f472b6', '#fb923c', '#94a3b8', '#e879f9', '#5eead4', '#c4b5fd'];

  // tracks hidden on the tone chart (by id); remembered in this browser
  const hidden = new Set();
  try { JSON.parse(localStorage.getItem('mixhog-album-hidden') || '[]').forEach((id) => hidden.add(id)); } catch (e) { /* storage blocked */ }
  let view = 'tonal';
  try { if (localStorage.getItem('mixhog-album-view') === 'diff') view = 'diff'; } catch (e) { /* ignore */ }
  const saveHidden = () => { try { localStorage.setItem('mixhog-album-hidden', JSON.stringify([...hidden])); } catch (e) { /* ignore */ } };

  function latestFor(t) {
    const list = A.saved.get(t.id) || [];
    const exact = list.find((a) => a.version === t.version);
    return exact ? { a: exact, stale: false } : (list.length ? { a: list[list.length - 1], stale: true } : null);
  }

  // shape of a track's spectrum with its own level removed (mean of 100 Hz–5 kHz = 0)
  function shape(bands) {
    const tot = bands.map((b) => b.total);
    let s = 0, n = 0;
    J.BANDS.forEach((f, i) => { if (f >= 100 && f <= 5000 && tot[i] > -150) { s += tot[i]; n++; } });
    const m = n ? s / n : 0;
    return tot.map((v) => (v > -150 ? v - m : null));
  }

  function render() {
    const box = $('#album-result');
    if (!box) return;
    const pick = $('.album-target-pick');
    if (pick) $('#album-target-home').append(pick);   // park the target picker before clearing
    box.innerHTML = '';
    const tracks = A.state.tracks;
    if (!tracks.length) { box.append(h('p', { class: 'hint', text: 'No tracks yet.' })); return; }
    const rows = tracks.map((t, i) => ({ t, i, s: latestFor(t) }));
    const have = rows.filter((r) => r.s);
    const missing = rows.filter((r) => !r.s || r.s.stale).length;
    $('#album-run').textContent = missing ? `Analyse ${missing} missing / outdated` : 'Re-analyse all';

    if (!have.length) { box.append(h('p', { class: 'hint', text: 'No saved analyses yet. Click “Analyse missing / outdated” to measure every track.' })); return; }

    const shapes = have.map((r) => shape(r.s.a.summary.bands));
    const mean = J.BANDS.map((_, i) => {
      const v = shapes.map((sh) => sh[i]).filter((x) => x != null);
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : -200;
    });
    const lufs = have.map((r) => r.s.a.summary.integratedLufs).filter((v) => v != null).sort((a, b) => a - b);
    const median = lufs.length ? lufs[Math.floor((lufs.length - 1) / 2)] : NaN;

    const findings = [];
    const zoneHead = J.ZONES.map((z) => h('th', { text: z.name, title: `${z.lo}–${z.hi} Hz, vs album average` }));
    const tbody = h('tbody');
    rows.forEach((r) => {
      const label = `${r.i + 1}. ${r.t.title}`;
      if (!r.s) {
        tbody.append(h('tr', { class: 'dim' }, h('td', { text: label }), h('td', { colspan: 5 + J.ZONES.length, text: 'not analysed yet' })));
        return;
      }
      const s = r.s.a.summary;
      const zd = A.zoneDeltas(s.bands, mean);
      const dl = s.integratedLufs - median;
      if (Math.abs(dl) > 1.5) findings.push({ sev: 'warn', text: `${label} is ${fmt(Math.abs(dl))} LU ${dl > 0 ? 'louder' : 'quieter'} than the album median (${fmt(median)} LUFS).`, tip: 'On shuffle this is masked by streaming normalisation, but played as an album the jump is audible. Match by ear across transitions, then check here.' });
      zd.forEach((z) => {
        if (Math.abs(z.d) > 2.5 && z.id !== 'air') findings.push({ sev: 'info', text: `${label}: ${z.name} ${fmt(z.d, 2, true)} dB vs the album average.`, tip: 'Fine if the song calls for it. If not, this is the track that will sound out of place.' });
        if (z.id === 'air' && Math.abs(z.d) > 3.5) findings.push({ sev: 'info', text: `${label} is ${z.d > 0 ? 'brighter' : 'darker'} up top (${fmt(z.d, 2, true)} dB air) than the rest of the album.` });
      });
      if (s.truePeakDb > -1) findings.push({ sev: 'warn', text: `${label} peaks at ${fmt(s.truePeakDb, 2)} dBTP (above −1).` });
      const cell = (v, warnAt, d = 2, plus = true) => h('td', { class: 'mono' + (Math.abs(v) > warnAt ? ' chg' : ''), text: fmt(v, d, plus) });
      tbody.append(h('tr', null,
        h('td', null, h('i', { class: 'swatch', style: `background:${PALETTE[r.i % PALETTE.length]}` }), label),
        h('td', { class: 'mono' + (r.s.stale ? ' warn-txt' : ''), title: r.s.stale ? `Analysis is of v${r.s.a.version}; track is now v${r.t.version}` : '', text: `${r.s.a.summary.bounce != null ? 'b' + r.s.a.summary.bounce : 'v' + r.s.a.version}${r.s.stale ? ' ⚠' : ''}` }),
        h('td', { class: 'mono' + (Math.abs(dl) > 1.5 ? ' chg' : ''), text: fmt(s.integratedLufs) }),
        h('td', { class: 'mono' + (s.truePeakDb > -1 ? ' chg' : ''), text: fmt(s.truePeakDb, 2, false) }),
        h('td', { class: 'mono', text: fmt(s.plr, 2, false) }),
        h('td', { class: 'mono', text: fmt(s.lra, 2, false) }),
        zd.map((z) => cell(z.d, 2.5))));
    });

    box.append(h('div', { class: 'table-scroll' }, h('table', { class: 'res album' },
      h('thead', null, h('tr', null, h('th', { text: 'Track' }), h('th', { text: 'Bounce', class: 'has-tip', title: J.termTip('Bounce') }), h('th', { text: 'LUFS', class: 'has-tip', title: J.termTip('Integrated') + ' (LUFS)' }), h('th', { text: 'TP', class: 'has-tip', title: J.termTip('TP') + ' Here: the uploaded MP3, which reads a little higher than the WAV master.' }), h('th', { text: 'PLR', class: 'has-tip', title: J.termTip('PLR') }), h('th', { text: 'LRA', class: 'has-tip', title: J.termTip('LRA') }), zoneHead)),
      tbody)));
    box.append(h('p', { class: 'hint', text: `Album median ${fmt(median)} LUFS. Zone columns show each track's tone vs the album average (dB), so the odd one out stands out. ⚠ = analysis is from an older version.` }));

    const c = h('canvas', { class: 'chart' });
    const picker = h('div', { class: 'album-pick' });
    let drawTone = null;
    const redraw = () => drawTone && drawTone();
    const chips = have.map((r) => {
      const chip = h('button', { type: 'button', class: 'chip' + (hidden.has(r.t.id) ? ' off' : ''), title: 'Show / hide on the chart' },
        h('i', { class: 'swatch', style: `background:${PALETTE[r.i % PALETTE.length]}` }), `${r.i + 1}. ${r.t.title}`);
      chip.addEventListener('click', () => {
        if (hidden.has(r.t.id)) hidden.delete(r.t.id); else hidden.add(r.t.id);
        chip.classList.toggle('off', hidden.has(r.t.id)); saveHidden(); redraw();
      });
      return { chip, id: r.t.id };
    });
    const setAll = (show) => { chips.forEach(({ chip, id }) => { if (show) hidden.delete(id); else hidden.add(id); chip.classList.toggle('off', !show); }); saveHidden(); redraw(); };
    picker.append(h('button', { type: 'button', class: 'btn small', text: 'All', onclick: () => setAll(true) }), h('button', { type: 'button', class: 'btn small', text: 'None', onclick: () => setAll(false) }), ...chips.map((x) => x.chip));
    // view: 'tonal' = the same tonal-balance chart as the report (one track here = its report chart),
    //       'diff'  = each track minus the album average
    const seg = h('div', { class: 'seg' },
      h('button', { type: 'button', 'data-v': 'tonal', text: 'Tonal balance' }),
      h('button', { type: 'button', 'data-v': 'diff', text: 'Difference from album average' }));
    const sub = h('small');
    const setView = (v) => {
      view = v; try { localStorage.setItem('mixhog-album-view', v); } catch (e) { /* ignore */ }
      seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.dataset.v === v));
      if (pick) pick.hidden = v !== 'tonal';   // only the tonal chart uses the target
      sub.textContent = v === 'tonal'
        ? `Same chart as the report: level-matched 100 Hz–5 kHz against the target · ${A.DETAIL_LABEL[A.detail()]}`
        : `Each line is one track minus the album-average curve. Flat = sits right in the album. The average always includes every analysed track · ${A.DETAIL_LABEL[gridRes]}`;
      redraw();
    };
    seg.addEventListener('click', (e) => { const x = e.target.closest('button'); if (x) setView(x.dataset.v); });
    const coarse = have.filter((r) => !r.s.a.summary.fineTotal).length;
    // the difference view needs one shared grid: fine if every analysis has it, else 1/3 octave
    const gridRes = coarse ? 3 : A.detail();
    const specs = have.map((r) => A.specOf(r.s.a.summary, gridRes));
    const lvl = (sp) => { let s2 = 0, n = 0; sp.f.forEach((f, i) => { if (f >= 100 && f <= 5000 && sp.total[i] > -150) { s2 += sp.total[i]; n++; } }); return n ? s2 / n : 0; };
    const shapes2 = specs.map((sp) => { const m = lvl(sp); return sp.total.map((v) => (v > -150 ? v - m : null)); });
    const grid = specs[0].f;
    const mean2 = grid.map((_, i) => { const v = shapes2.map((sh) => sh[i]).filter((x) => x != null); return v.length ? v.reduce((x, y2) => x + y2, 0) / v.length : null; });
    box.append(h('h3', { style: 'margin-top:22px;flex-wrap:wrap;gap:10px' }, 'Album tone', h('span', { class: 'h-right' }, pick || '', seg)), h('p', { class: 'hint', style: 'margin-top:4px' }, sub), picker, c);
    if (coarse && A.detail() > 3) box.append(h('p', { class: 'hint', text: `${coarse} track${coarse === 1 ? ' was' : 's were'} analysed before the detail setting existed, so ${coarse === 1 ? 'it shows' : 'they show'} in 1/3 octaves. Use “Re-analyse all” above to see every track at ${A.DETAIL_LABEL[A.detail()]}.` }));
    const tonalDraw = (g, w, H, dpr) => A.drawTonalCurves(have.filter((r) => !hidden.has(r.t.id)).map((r) => ({
      spec: A.specOf(r.s.a.summary), color: PALETTE[r.i % PALETTE.length], width: 2, dots: have.filter((x) => !hidden.has(x.t.id)).length === 1,
    })))(g, w, H, dpr);
    const diffDraw = (g, w, H, dpr) => {
      const x0 = 34 * dpr, x1 = w - 10 * dpr, yt = 10 * dpr, yb = H - 22 * dpr;
      const y = (d) => yt + (yb - yt) * (1 - clamp((d + 9) / 18, 0, 1));
      A.dbAxis(g, y, -9, 9, 3, x0, x1, dpr); A.freqAxis(g, x0, x1, yb, dpr);
      g.strokeStyle = 'rgba(229,238,238,0.5)'; g.setLineDash([4 * dpr, 4 * dpr]); g.beginPath(); g.moveTo(x0, y(0)); g.lineTo(x1, y(0)); g.stroke(); g.setLineDash([]);
      have.forEach((r, k) => {
        if (hidden.has(r.t.id)) return;
        const sh = shapes2[k];
        g.strokeStyle = PALETTE[r.i % PALETTE.length]; g.lineWidth = 2 * dpr;
        polyline(g, grid.map((f, i) => [f, i]).filter(([f, i]) => f <= 16000 && sh[i] != null && mean2[i] != null).map(([f, i]) => [A.LOGX(f, x0, x1), y(sh[i] - mean2[i])]));
      });
    };
    drawTone = chart(c, (g, w, H, dpr) => (view === 'tonal' ? tonalDraw : diffDraw)(g, w, H, dpr));
    setView(view);

    if (findings.length) {
      box.append(h('h3', { style: 'margin-top:22px', text: 'Album notes' }));
      box.append(h('ul', { class: 'findings' }, findings.map((f) => h('li', { class: f.sev }, h('div', null, f.text, f.tip ? h('span', { class: 'tip', text: f.tip }) : null)))));
    } else {
      box.append(h('ul', { class: 'findings', style: 'margin-top:16px' }, h('li', { class: 'good', text: 'Loudness and tone are consistent across the analysed tracks.' })));
    }
  }

  async function runAll() {
    const tracks = A.state.tracks;
    const todo = tracks.filter((t) => { const s = latestFor(t); return !s || s.stale; });
    const list = todo.length ? todo : tracks;
    const btn = $('#album-run'), pr = $('#album-progress');
    btn.disabled = true; pr.hidden = false;
    try {
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        btn.textContent = `Analysing ${i + 1}/${list.length}: ${t.title}…`;
        const r = await A.analyseTrack(t, (p) => { pr.firstElementChild.style.width = ((i + p) / list.length * 100).toFixed(0) + '%'; });
        await A.saveAnalysis(t, r);
      }
      toast('Album analysed');
    } catch (e) { toast('Album analysis failed: ' + e.message, true); }
    finally { btn.disabled = false; pr.hidden = true; pr.firstElementChild.style.width = '0'; render(); }
  }

  let wired = false;
  document.addEventListener('jambi:admin', () => {
    if (wired) return;
    wired = true;
    $('#album-run').addEventListener('click', runAll);
    ['jambi:saved', 'jambi:tracks', 'jambi:target'].forEach((ev) => document.addEventListener(ev, render));
    document.addEventListener('jambi:tab', (e) => { if (e.detail === 'album') render(); });
  });
})();
