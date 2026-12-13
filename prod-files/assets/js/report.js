/* Shared by the site (app.js) and the MixHog plugin: UI helpers, the analysis report
   (findings + charts) and spectrum helpers. Loaded after bands.js. */
(function () {
  'use strict';
  const J = window.JAMBI;

  // ======================================================================= ui helpers
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v; // only ever used with static strings
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const fmtTime = (s) => {
    if (!isFinite(s) || s < 0) s = 0;
    const m = Math.floor(s / 60), sec = Math.floor(s % 60);
    return `${m}:${String(sec).padStart(2, '0')}`;
  };
  const fmt = (v, d = 2, plus = false) => {
    if (!isFinite(v)) return '–';
    const t = v.toFixed(d);
    if (/^-0(\.0*)?$/.test(t)) return t.slice(1); // no "-0.0"
    return (plus && v > 0 ? '+' : '') + t;
  };
  const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.round(b / 1024) + ' KB');
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const dbp = (p) => (p > 1e-20 ? 10 * Math.log10(p) : -200);
  // side/mid ratios: anything below -40 dB is effectively mono
  const fmtSide = (v) => (v < -40 ? 'mono (< −40 dB)' : fmt(v) + ' dB');
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const COLORS = {};
  const loadColors = () => ['bg', 'bg-2', 'card', 'line', 'line-2', 'text', 'muted', 'faint', 'teal', 'side', 'warn', 'bad', 'good']
    .forEach((k) => { COLORS[k] = css('--' + k); });

  function fitCanvas(c) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = c.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width * dpr)), hgt = Math.max(1, Math.round(r.height * dpr));
    if (c.width !== w || c.height !== hgt) { c.width = w; c.height = hgt; }
    return { w, h: hgt, dpr };
  }
  J.ui = { $, $$, h, fmtTime, fmt, fmtSize, clamp, dbp, fmtSide, css, COLORS, loadColors, fitCanvas };

  // ---- glossary: one place for what every measurement means. Hover text on labels (J.termTip,
  // [data-term] elements) and the Help tab's glossary both read it, on the site and in the plugin.
  const TERMS = [
    { k: 'LUFS', name: 'Loudness Units relative to Full Scale', tip: 'Loudness the way ears hear it (ITU-R BS.1770). Streaming services turn every song to the same LUFS: Spotify and YouTube −14, Apple Music −16.' },
    { k: 'LU', name: 'Loudness Unit', tip: 'A difference in loudness. 1 LU = 1 dB.' },
    { k: 'Integrated', tip: 'Loudness of the whole song (so far, on the live meter), with the quiet parts gated out. The number streaming services normalise to.' },
    { k: 'Short-term', tip: 'Loudness over the last 3 seconds. The one to watch while playing: choruses should read louder than verses.' },
    { k: 'Momentary', tip: 'Loudness over the last 0.4 seconds. Jumpy, it follows individual hits.' },
    { k: 'Max short-term', tip: 'The loudest 3-second stretch of the song, usually the biggest chorus.' },
    { k: 'LRA', alias: ['Loudness range'], name: 'Loudness Range (EBU R128)', tip: 'How much the loudness moves between the quieter and louder parts of the song, in LU (short-term loudness, 10th to 95th percentile). Low (2–4 LU) = flat and squashed, rock masters often 4–8 LU, high = big dynamics.' },
    { k: 'PLR', name: 'Peak-to-Loudness Ratio', tip: 'True peak minus integrated loudness, in dB: how far the transients poke above the average level. Around 6–7 dB = heavily limited, punchy rock masters 8–11 dB, 14+ = very dynamic.' },
    { k: 'TP', alias: ['True peak', 'dBTP'], name: 'True peak (dBTP)', tip: 'The highest level including peaks between samples, which appear after conversion and MP3/AAC encoding. Keep masters at −1 dBTP or lower.' },
    { k: 'dBFS', alias: ['Peak (sample)'], name: 'Decibels relative to Full Scale', tip: '0 dBFS is the loudest a digital sample can be. Sample peak = the highest sample value (true peak can read higher).' },
    { k: 'Crest factor', tip: 'Sample peak minus RMS level, in dB, on the raw (unweighted) signal. Like PLR: higher = more punch and transients, lower = more compressed.' },
    { k: 'Correlation', alias: ['Phase correlation'], tip: 'How alike left and right are, from −1 to +1. +1 = mono, around 0 = very wide, below 0 = out of phase, so parts cancel in mono. Keep it above +0.3.' },
    { k: 'Low-end side', alias: ['Low-end side (<120 Hz)', 'Low-end width'], tip: 'Side (stereo) level below 120 Hz compared with the mid, in dB. More negative = more mono, tighter bass. Bass and kick usually want to be near mono.' },
    { k: 'Clipping', alias: ['Overs'], tip: 'Overs = samples above 0 dBFS (possible in float files). Events = runs of 3 or more samples at full scale, a sign of hard clipping.' },
    { k: 'Bounce', tip: 'The bounce number from the file name (b), or the upload version (v) when the file name has none. Only you see it.' },
  ];
  const termIndex = new Map();
  TERMS.forEach((t) => [t.k, ...(t.alias || [])].forEach((n) => termIndex.set(n.toLowerCase(), t)));
  J.TERMS = TERMS;
  J.term = (label) => termIndex.get(String(label).replace(/\s*\(.*\)$/, '').trim().toLowerCase()) || termIndex.get(String(label).trim().toLowerCase()) || null;
  // hover text for a label, e.g. "PLR: Peak-to-Loudness Ratio. True peak minus…"
  J.termTip = (label) => { const t = J.term(label); return t ? (t.name ? `${t.k}: ${t.name}. ` : '') + t.tip : ''; };
  // static labels marked data-term="…" (meters in the page) get their hover text once the page has loaded
  const tipStatic = () => document.querySelectorAll('[data-term]').forEach((el) => { const tip = J.termTip(el.dataset.term); if (tip) { el.title = tip; el.classList.add('has-tip'); } });
  if (typeof document !== 'undefined' && document.querySelectorAll) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tipStatic); else tipStatic();
  }

  /**
   * Report + chart toolkit. ctx: { targetCurve() -> {db, tol, label, ref?}, detail() -> 3|6|12|24,
   *   selectSolo(id)? (adds "Solo" buttons to the resonance table) }
   */
  J.makeReport = function (ctx) {
  const targetCurve = () => ctx.targetCurve();
  const detail = () => ctx.detail();

  // Align target to measured levels using 100 Hz – 5 kHz (so overall level doesn't matter)
  function alignOffset(measuredDb, tgtDb, freqs = J.BANDS) {
    let s = 0, n = 0;
    freqs.forEach((f, i) => { if (f >= 100 && f <= 5000 && measuredDb[i] > -150 && tgtDb[i] > -150) { s += measuredDb[i] - tgtDb[i]; n++; } });
    return n ? s / n : 0;
  }


  // ---- display spectra: every frequency chart (live EQ, report, compare, album) draws from these,
  // on the same grid, at the detail chosen in Settings, so they all agree.
  const DETAIL_LABEL = { 3: '1/3 octave', 6: '1/6 octave', 12: '1/12 octave', 24: '1/24 octave' };
  const specCache = new WeakMap();
  // src: a full analysis (has .fine {mid, side}), a saved summary (.fineTotal) or anything with .bands
  function specOf(src, res = detail()) {
    if (!src) return null;
    let c = specCache.get(src);
    if (!c) { c = {}; specCache.set(src, c); }
    if (c[res]) return c[res];
    const lin = (a) => a.map((v) => Math.pow(10, v / 10));
    let out;
    if (src.fine) {
      const m = lin(src.fine.mid), sd = lin(src.fine.side), t = m.map((v, i) => v + sd[i]);
      const M = J.displayBands(m, res), S = J.displayBands(sd, res), T = J.displayBands(t, res);
      out = { f: T.f, total: T.v, mid: M.v, side: S.v, res };
    } else if (src.fineTotal) {
      const T = J.displayBands(lin(src.fineTotal), res);
      out = { f: T.f, total: T.v, res };
    } else {
      const ok = src.bands.filter((b) => b.fc <= 20000);
      out = { f: ok.map((b) => b.fc), total: ok.map((b) => b.total), mid: ok.map((b) => b.mid), side: ok.map((b) => b.side), res: 3, coarse: true };
    }
    c[res] = out;
    return out;
  }
  // Target curve (and tolerance) on any frequency grid
  function targetAt(freqs) {
    const T = targetCurve();
    let tf = J.BANDS, tv = T.db;
    if (T.ref) { const rs = specOf(T.ref); tf = rs.f; tv = rs.total; }
    return {
      db: freqs.map((f) => J.interpLog(tf, tv, f)),
      tol: freqs.map((f) => J.interpLog(J.BANDS, T.tol, f)),
      label: T.label,
    };
  }
  // Level of curve B that matches curve A over 100 Hz – 5 kHz (grids may differ)
  function matchOffset(fa, va, fb, vb) {
    let s = 0, n = 0;
    fa.forEach((f, i) => { if (f >= 100 && f <= 5000 && va[i] > -150) { const b = J.interpLog(fb, vb, f); if (b > -150) { s += va[i] - b; n++; } } });
    return n ? s / n : 0;
  }

  // ======================================================================= findings
  function buildFindings(r, opts = {}) {
    const out = [];
    const add = (sev, text, tip) => out.push({ sev, text, tip });
    const T = targetCurve();
    const meas = r.bands.map((b) => b.total);
    const off = alignOffset(meas, T.db);
    const tName = T.label === 'reference' ? 'your reference' : `typical ${(T.name || 'alt rock').toLowerCase()} masters`;

    // loudness
    const I = r.integratedLufs;
    if (isFinite(I)) {
      const spot = -14 - I;
      const refI = T.ref && T.ref !== r ? T.ref.integratedLufs : NaN;
      const [lo, hi] = T.lufs || J.genre('altrock').lufs;
      const gName = (T.name || 'alt rock').toLowerCase();
      const neg = (v) => String(v).replace('-', '−');
      if (isFinite(refI)) {
        const d = I - refI;
        add(Math.abs(d) <= 1 ? 'good' : 'info', `Loudness ${fmt(I)} LUFS: ${Math.abs(d) <= 0.05 ? 'the same as' : fmt(Math.abs(d)) + ' LU ' + (d > 0 ? 'louder' : 'quieter') + ' than'} your reference (${fmt(refI)} LUFS). Spotify plays it ${fmt(Math.max(0, -spot))} dB quieter.`,
          d < -3 ? 'Fine for a mix. As a master it will sound smaller next to the reference until it is pushed closer.' : d > 1 ? 'Louder than the reference costs punch and gains nothing on streaming, where both are normalised.' : '');
      } else if (I > hi) add('warn', `Very loud: ${fmt(I)} LUFS integrated, above the usual ${gName} range (${neg(lo)} to ${neg(hi)}). Spotify will turn it down ${fmt(-spot)} dB.`, 'Past the top of the range you are mostly trading punch and transients for loudness that streaming normalisation takes away again.');
      else if (I >= lo) add('good', `Loudness ${fmt(I)} LUFS is in the usual ${gName} master range (${neg(lo)} to ${neg(hi)}). Spotify plays it ${fmt(Math.max(0, -spot))} dB quieter.`);
      else if (I >= lo - 5) add('info', `${fmt(I)} LUFS is quieter than most ${gName} masters (${neg(lo)} to ${neg(hi)}). That's fine for a mix; for a final master you'd usually push into that range.`);
      else add('info', `${fmt(I)} LUFS is mix level, not master level. Good headroom for mastering.`);
    }
    // peaks
    if (opts.lossy) add(r.truePeakDb > 0 ? 'warn' : 'info', `True peak ${fmt(r.truePeakDb, 2, true)} dBTP in this ${opts.lossy}. Encoding raises peaks by a few tenths of a dB, so your WAV master reads lower.`, 'What matters is the WAV you send for release: keep it at or under −1 dBTP. The Jambi Mix Bus plugin measures it straight off your master bus.');
    else if (r.truePeakDb > 0) add('bad', `True peak is ${fmt(r.truePeakDb, 2, true)} dBTP: over 0 dB. This will distort on conversion or lossy playback.`, 'Set the limiter ceiling to −1.0 dBTP with true-peak mode on.');
    else if (r.truePeakDb > -1) add('warn', `True peak ${fmt(r.truePeakDb, 2)} dBTP is above −1 dBTP.`, 'Streaming services recommend ≤ −1 dBTP so the lossy encode does not clip. Lower the limiter ceiling.');
    else add('good', `True peak ${fmt(r.truePeakDb, 2)} dBTP: safe headroom for streaming encodes.`);
    if (r.overs > 0) add('bad', `${r.overs.toLocaleString()} samples go over 0 dBFS in the decoded file. That is clipping.`, 'Usually the MP3 was encoded from a master with no headroom. Re-export with the ceiling at −1 dBTP.');
    else if (r.clipEvents > 3) add('warn', `${r.clipEvents} spots where the waveform sits flat at full scale (3+ samples). Possible clipping.`, 'Check the master bus or limiter for hard clipping, especially on snare hits.');
    // dynamics
    if (isFinite(r.plr)) {
      if (r.plr < 7) add('warn', `Peak-to-loudness ratio is only ${fmt(r.plr)} dB: heavily limited.`, 'Punchy rock masters usually sit around 8–11 dB PLR. Try less limiter gain, or control peaks earlier with bus compression or a clipper on drums.');
      else if (r.plr > 14) add('info', `PLR ${fmt(r.plr)} dB: very dynamic, with lots of transient headroom left.`);
    }
    if (r.lra < 3) add('info', `Loudness range is ${fmt(r.lra)} LU: the song stays at nearly the same loudness throughout.`, 'Fine for a wall-of-sound track. If verses and choruses should contrast, automate levels before the master.');
    else if (r.lra > 12) add('info', `Loudness range is ${fmt(r.lra)} LU: big swings between quiet and loud sections.`);

    // tonal balance by zone
    J.ZONES.forEach((z) => {
      let s = 0, tol = 0, n = 0;
      J.BANDS.forEach((f, i) => { if (f >= z.lo && f < z.hi && f <= 16000) { s += meas[i] - (T.db[i] + off); tol += T.tol[i]; n++; } });
      if (!n) return;
      const d = s / n, tl = tol / n;
      const range = `${z.lo < 1000 ? z.lo : z.lo / 1000 + 'k'}–${z.hi < 1000 ? z.hi : (z.hi >= 20000 ? '20k' : z.hi / 1000 + 'k')} Hz`;
      if (d > tl) {
        const what = z.id === 'sub' ? 'Subs may be too loud' : z.id === 'lowmid' ? 'Low-mid build-up (mud)' : z.id === 'uppermid' ? 'Upper mids are forward, could be harsh' : z.id === 'bass' ? 'Bass is heavy' : z.id === 'air' ? 'Top end may be brittle' : `${z.name} ${z.plural ? 'are' : 'is'} hot`;
        add(d > tl * 1.6 ? 'bad' : 'warn', `${what}: ${z.name} (${range}) ${z.plural ? 'are' : 'is'} ${fmt(d, 2, true)} dB above ${tName}.`, z.tip);
      } else if (d < -tl) {
        const what = z.id === 'sub' ? 'Sub is light' : z.id === 'air' ? 'Top end is dull' : `${z.name} ${z.plural ? 'are' : 'is'} recessed`;
        add('warn', `${what}: ${z.name} (${range}) ${z.plural ? 'are' : 'is'} ${fmt(d, 2)} dB below ${tName}.`, z.tip);
      }
    });

    // resonances
    r.resonances.filter((p) => p.excess >= 3).forEach((p) => {
      const z = J.ZONES.find((x) => x.id === p.zone);
      const low = p.f < 140;
      add(p.excess >= 5 ? 'warn' : 'info',
        `Build-up around ${p.f >= 1000 ? (p.f / 1000).toFixed(1) + ' kHz' : p.f + ' Hz'}: ${fmt(p.excess)} dB above its neighbours (${z ? z.name.toLowerCase() : ''}).`,
        low ? 'Low peaks are often the song key\'s root note or the kick tuning. Solo the Sub/Bass band: if one note booms, notch it on the bass or use dynamic EQ.'
          : `Try a narrow cut (Q≈${Math.max(2, Math.min(10, Math.round(p.q)))}) of 2–4 dB around this frequency on the busiest instrument there, or use dynamic EQ.`);
    });

    // stereo
    if (r.correlation < 0) add('bad', `Overall phase correlation is ${fmt(r.correlation, 2)}: parts of the mix are out of phase and will cancel in mono.`, 'Check for flipped polarity, wide stereo plugins, or double-tracked guitars with phase problems. Use the Mono listen mode.');
    else if (r.correlation < 0.3) add('warn', `Correlation ${fmt(r.correlation, 2)}: very wide. Check how it holds up in mono.`);
    if (r.lowSideDb > -8) add('bad', `Low end is not centred: side energy below 120 Hz is only ${fmt(-r.lowSideDb)} dB under the mid.`, 'Keep kick and bass mono below ~120 Hz (mono-maker or M/S EQ high-pass on the side). This tightens the low end and helps vinyl and club playback.');
    else if (r.lowSideDb > -14) add('warn', `Some stereo spread in the low end (side ${fmt(r.lowSideDb)} dB vs mid below 120 Hz).`, 'Consider narrowing everything below ~120 Hz.');
    else add('good', `Low end is nicely centred below 120 Hz (side: ${fmtSide(r.lowSideDb)}).`);
    if (T.ref && isFinite(T.ref.lowSideDb) && T.ref !== r) {
      const d = r.lowSideDb - T.ref.lowSideDb;
      if (Math.abs(d) > 3) add(Math.abs(d) > 6 ? 'warn' : 'info', `Low end is ${d > 0 ? 'wider' : 'narrower'} than your reference: side below 120 Hz ${fmtSide(r.lowSideDb)} vs ${fmtSide(T.ref.lowSideDb)}.`,
        d > 0 ? 'Narrow below ~120 Hz (mono-maker or a side high-pass) to get the reference\'s focused low end.' : 'Fine for punch. Only widen if the reference\'s low end feels bigger, e.g. a touch of stereo on the bass\'s upper harmonics, not the sub.');
      else add('good', `Low-end width matches your reference (${fmtSide(r.lowSideDb)} vs ${fmtSide(T.ref.lowSideDb)}).`);
    }
    if (r.sideDb < -20) add('info', `The mix is nearly mono overall (side: ${fmtSide(r.sideDb)}). Double-tracked guitars panned wide can add width.`);
    const dc = Math.max(Math.abs(r.dcOffset[0]), Math.abs(r.dcOffset[1]));
    if (dc > 0.002) add('warn', `DC offset detected (${(dc * 100).toFixed(2)}%).`, 'Put a high-pass filter (~20 Hz) on the master or the offending track.');

    const order = { bad: 0, warn: 1, info: 2, good: 3 };
    return out.sort((a, b) => order[a.sev] - order[b.sev]);
  }

  // ======================================================================= report rendering
  const chartDraws = new Map(); // canvas -> draw fn
  const chartRO = new ResizeObserver((entries) => entries.forEach((e) => { const fn = chartDraws.get(e.target); if (fn) fn(); }));
  function chart(canvas, drawFn) {
    const run = () => { const d = fitCanvas(canvas); const g = canvas.getContext('2d'); g.clearRect(0, 0, d.w, d.h); drawFn(g, d.w, d.h, d.dpr); };
    chartDraws.set(canvas, run);
    chartRO.observe(canvas);
    requestAnimationFrame(run);
    return run;
  }

  const LOGX = (f, x0, x1) => x0 + (x1 - x0) * (Math.log10(f / 20) / Math.log10(1000));
  function freqAxis(g, x0, x1, yb, dpr) {
    g.fillStyle = COLORS.faint; g.font = `${10 * dpr}px ${css('--mono')}`; g.textAlign = 'center'; g.textBaseline = 'top';
    [[50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k']].forEach(([f, t]) => {
      const x = LOGX(f, x0, x1);
      g.strokeStyle = COLORS.line; g.beginPath(); g.moveTo(x, 8 * dpr); g.lineTo(x, yb); g.stroke();
      g.fillText(t, x, yb + 4 * dpr);
    });
  }
  function dbAxis(g, y, lo, hi, step, x0, x1, dpr) {
    g.font = `${10 * dpr}px ${css('--mono')}`; g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let d = Math.ceil(lo / step) * step; d <= hi; d += step) {
      g.strokeStyle = COLORS.line; g.beginPath(); g.moveTo(x0, y(d)); g.lineTo(x1, y(d)); g.stroke();
      g.fillStyle = COLORS.faint; g.fillText(String(d), x0 - 5 * dpr, y(d));
    }
  }
  function polyline(g, pts) { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); }

  // Tonal balance chart. curves: [{ spec, color, width, dash, dots }]. Every curve is level-matched
  // to the first one (100 Hz – 5 kHz) and the target is drawn aligned to the first curve too,
  // so one track here looks exactly like its report.
  function drawTonalCurves(curves, opts = {}) {
    return (g, w, H, dpr) => {
      const live = curves.filter((c) => c && c.spec);
      const x0 = 34 * dpr, x1 = w - 10 * dpr, yt = 10 * dpr, yb = H - 22 * dpr;
      if (!live.length) { freqAxis(g, x0, x1, yb, dpr); return; }
      const base = live[0].spec;
      const keep = (f, v) => f <= 16000 && v > -150;
      const T = targetAt(base.f);
      const off = alignOffset(base.total, T.db, base.f);
      const shifted = live.map((c, k) => {
        const o = k === 0 || opts.absolute ? 0 : matchOffset(base.f, base.total, c.spec.f, c.spec.total);
        return { ...c, pts: c.spec.f.map((f, i) => [f, c.spec.total[i] + o]).filter(([f, v]) => keep(f, v)) };
      });
      const vals = shifted.flatMap((c) => c.pts.map((p) => p[1])).concat(base.f.filter((f) => f <= 16000).map((f, i) => T.db[i] + off));
      const hi = Math.ceil((Math.max(...vals) + 4) / 6) * 6, lo = hi - 48;
      const y = (d) => yt + (yb - yt) * (1 - clamp((d - lo) / (hi - lo), 0, 1));
      dbAxis(g, y, lo, hi, 6, x0, x1, dpr); freqAxis(g, x0, x1, yb, dpr);
      const X = (f) => LOGX(f, x0, x1);
      const idx = base.f.map((f, i) => i).filter((i) => base.f[i] <= 16000);
      if (opts.target !== false) {
        g.fillStyle = 'rgba(229,238,238,0.07)'; g.beginPath();
        idx.forEach((i, k) => (k ? g.lineTo(X(base.f[i]), y(T.db[i] + off + T.tol[i])) : g.moveTo(X(base.f[i]), y(T.db[i] + off + T.tol[i]))));
        [...idx].reverse().forEach((i) => g.lineTo(X(base.f[i]), y(T.db[i] + off - T.tol[i])));
        g.closePath(); g.fill();
        g.setLineDash([5 * dpr, 4 * dpr]); g.strokeStyle = 'rgba(229,238,238,0.6)'; g.lineWidth = 1.5 * dpr;
        polyline(g, idx.map((i) => [X(base.f[i]), y(T.db[i] + off)])); g.setLineDash([]);
      }
      // draw later curves first so the main one is on top
      [...shifted].reverse().forEach((c) => {
        g.strokeStyle = c.color; g.lineWidth = (c.width || 2) * dpr;
        if (c.dash) g.setLineDash(c.dash.map((d) => d * dpr));
        polyline(g, c.pts.map(([f, v]) => [X(f), y(v)])); g.setLineDash([]);
        if (c.dots && opts.target !== false) {
          const fine = base.res > 3;
          c.pts.forEach(([f, v]) => {
            const t = J.interpLog(base.f, T.db, f) + off, tol = J.interpLog(base.f, T.tol, f);
            const d = v - t, out = Math.abs(d) > tol;
            if (fine && !out) return;
            g.fillStyle = out ? (Math.abs(d) > tol * 1.6 ? COLORS.bad : COLORS.warn) : c.color;
            g.beginPath(); g.arc(X(f), y(v), (out ? (fine ? 2.5 : 4) : 2.5) * dpr, 0, Math.PI * 2); g.fill();
          });
        }
      });
    };
  }

  function drawTonal(r, prevSummary) {
    return drawTonalCurves([
      { spec: specOf(r), color: COLORS.teal, width: 2.5, dots: true },
      prevSummary ? { spec: specOf(prevSummary), color: COLORS.side, width: 1.5, dash: [2, 3] } : null,
    ]);
  }

  function drawMS(r) {
    return (g, w, H, dpr) => {
      const sp = specOf(r);
      const idx = sp.f.map((f, i) => i).filter((i) => sp.f[i] <= 16000 && sp.mid[i] > -150);
      const vals = idx.flatMap((i) => [sp.mid[i], sp.side[i]]).filter((v) => v > -150);
      const hi = Math.ceil((Math.max(...vals) + 4) / 6) * 6, lo = hi - 60;
      const x0 = 34 * dpr, x1 = w - 10 * dpr, yt = 10 * dpr, yb = H - 22 * dpr;
      const y = (d) => yt + (yb - yt) * (1 - clamp((d - lo) / (hi - lo), 0, 1));
      dbAxis(g, y, lo, hi, 12, x0, x1, dpr); freqAxis(g, x0, x1, yb, dpr);
      const X = (i) => LOGX(sp.f[i], x0, x1);
      // shade the "keep mono" zone
      g.fillStyle = 'rgba(248,113,113,0.06)'; g.fillRect(x0, yt, LOGX(120, x0, x1) - x0, yb - yt);
      g.fillStyle = 'rgba(167,139,250,0.15)'; g.beginPath();
      idx.forEach((i, k) => (k ? g.lineTo(X(i), y(sp.side[i])) : g.moveTo(X(i), y(sp.side[i]))));
      g.lineTo(X(idx[idx.length - 1]), yb); g.lineTo(X(idx[0]), yb); g.closePath(); g.fill();
      g.lineWidth = 2.5 * dpr;
      g.strokeStyle = COLORS.teal; polyline(g, idx.map((i) => [X(i), y(sp.mid[i])]));
      g.strokeStyle = COLORS.side; polyline(g, idx.map((i) => [X(i), y(sp.side[i])]));
    };
  }

  function cmap(t) {
    const stops = [[0, 10, 14, 15], [0.3, 12, 60, 64], [0.55, 20, 150, 140], [0.75, 45, 212, 191], [0.9, 250, 204, 21], [1, 255, 250, 235]];
    t = clamp(t, 0, 1);
    for (let i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        const a = stops[i - 1], b = stops[i], u = (t - a[0]) / (b[0] - a[0]);
        return [a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u];
      }
    }
    return stops[stops.length - 1].slice(1);
  }

  function spectroImage(sp) {
    const c = document.createElement('canvas');
    c.width = sp.cols; c.height = sp.rows;
    const g = c.getContext('2d');
    const img = g.createImageData(sp.cols, sp.rows);
    let mx = -200;
    for (const v of sp.data) if (v > mx) mx = v;
    const lo = mx - 60;
    for (let col = 0; col < sp.cols; col++) {
      for (let row = 0; row < sp.rows; row++) {
        const v = sp.data[col * sp.rows + row];
        const [rr, gg, bb] = cmap((v - lo) / 60);
        const p = ((sp.rows - 1 - row) * sp.cols + col) * 4;
        img.data[p] = rr; img.data[p + 1] = gg; img.data[p + 2] = bb; img.data[p + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  // Live charts (spectrogram + loudness curve) that need a moving playhead.
  // Each entry: { sc, lc, img, r, media: () => HTMLMediaElement|null, drawnAt }
  let liveCharts = [];

  function drawSpectro(canvas, img, r, media) {
    const { w, h: H, dpr } = fitCanvas(canvas);
    const g = canvas.getContext('2d');
    const x0 = 38 * dpr, x1 = w - 6 * dpr;
    g.clearRect(0, 0, w, H);
    g.imageSmoothingEnabled = true;
    g.drawImage(img, x0, 0, x1 - x0, H);
    const rows = r.spectrogram.rows;
    g.font = `${10 * dpr}px ${css('--mono')}`; g.textAlign = 'right'; g.textBaseline = 'middle';
    [[50, '50'], [100, '100'], [250, '250'], [500, '500'], [1000, '1k'], [2500, '2.5k'], [5000, '5k'], [10000, '10k']].forEach(([f, t]) => {
      const row = 6 * Math.log2(f / 20);
      const yy = H * (1 - (row + 0.5) / rows);
      g.fillStyle = COLORS.faint; g.fillText(t, x0 - 5 * dpr, yy);
      g.fillStyle = 'rgba(10,14,15,0.35)'; g.fillRect(x0, yy, 6 * dpr, 1);
    });
    playhead(g, x0, x1, H, r.duration, dpr, media);
  }

  function drawLoudCurve(canvas, r, media) {
    const { w, h: H, dpr } = fitCanvas(canvas);
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, w, H);
    const x0 = 38 * dpr, x1 = w - 6 * dpr;
    const c = r.shortTermCurve;
    const hi = Math.min(0, Math.ceil(Math.max(...c, r.integratedLufs) + 2)), lo = hi - 24;
    const y = (v) => 6 * dpr + (H - 12 * dpr) * (1 - clamp((v - lo) / (hi - lo), 0, 1));
    g.font = `${10 * dpr}px ${css('--mono')}`; g.textAlign = 'right'; g.textBaseline = 'middle';
    [[-14, '−14'], [r.integratedLufs, 'I']].forEach(([v, t]) => {
      if (!isFinite(v)) return;
      g.strokeStyle = t === 'I' ? 'rgba(45,212,191,0.4)' : COLORS.line; g.setLineDash([3 * dpr, 3 * dpr]);
      g.beginPath(); g.moveTo(x0, y(v)); g.lineTo(x1, y(v)); g.stroke(); g.setLineDash([]);
      g.fillStyle = COLORS.faint; g.fillText(t, x0 - 5 * dpr, y(v));
    });
    g.strokeStyle = COLORS.teal; g.lineWidth = 1.5 * dpr;
    polyline(g, c.map((v, i) => [x0 + (x1 - x0) * (i * 0.5 / r.duration), y(v)]));
    g.fillStyle = COLORS.faint; g.textAlign = 'left'; g.fillText('short-term LUFS', x0 + 6 * dpr, 12 * dpr);
    playhead(g, x0, x1, H, r.duration, dpr, media);
  }

  function playhead(g, x0, x1, H, dur, dpr, media) {
    const m = media && media();
    if (!m || !isFinite(m.currentTime) || !dur) return;
    const x = x0 + (x1 - x0) * clamp(m.currentTime / dur, 0, 1);
    g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(Math.round(x), 0, Math.max(1, dpr), H);
  }


  function drawPlayheads() {
    liveCharts = liveCharts.filter((c) => document.body.contains(c.sc));
    for (const c of liveCharts) {
      const m = c.media && c.media();
      const t = m ? m.currentTime : -1;
      if ((!m || m.paused) && c.drawnAt === t) continue;
      c.drawnAt = t;
      drawSpectro(c.sc, c.img, c.r, c.media);
      drawLoudCurve(c.lc, c.r, c.media);
    }
  }

  function chartFrac(e) {
    const rect = e.currentTarget.getBoundingClientRect();
    return clamp((e.clientX - rect.left - 38) / (rect.width - 44), 0, 1);
  }

  function stat(k, v, unit, cls) {
    const tip = J.termTip(k);
    return h('div', { class: 'readout' }, h('div', { class: 'k' + (tip ? ' has-tip' : ''), text: k, title: tip || null }), h('div', { class: 'v' + (cls ? ' ' + cls : '') }, v, unit ? h('small', { text: unit }) : null));
  }

  // Compact, storable version of a full analysis (no spectrogram)
  function summarize(r) {
    const n1 = (v) => (isFinite(v) ? Math.round(v * 10) / 10 : null);
    const n2 = (v) => (isFinite(v) ? Math.round(v * 100) / 100 : null);
    return {
      duration: n2(r.duration), integratedLufs: n2(r.integratedLufs), truePeakDb: n2(r.truePeakDb), samplePeakDb: n2(r.samplePeakDb),
      lra: n2(r.lra), plr: n2(r.plr), crestDb: n2(r.crestDb), maxShortTerm: n2(r.maxShortTerm), correlation: n2(r.correlation),
      lowSideDb: n2(r.lowSideDb), sideDb: n2(r.sideDb), clipEvents: r.clipEvents, overs: r.overs,
      bands: r.bands.map((b) => ({ fc: b.fc, mid: n1(b.mid), side: n1(b.side), total: n1(b.total) })),
      resonances: r.resonances,
      // total fine spectrum (1/24 octave densities, dB) so saved analyses draw at any detail
      fineTotal: r.fine ? r.fine.mid.map((m, i) => Math.round(10 * Math.log10(Math.pow(10, m / 10) + Math.pow(10, r.fine.side[i] / 10)) * 10) / 10) : undefined,
    };
  }

  // Per-zone tonal deviation of one analysis vs a reference curve (both aligned 100 Hz–5 kHz)
  function zoneDeltas(bandsA, refDb) {
    const meas = bandsA.map((b) => b.total);
    const off = alignOffset(meas, refDb);
    return J.ZONES.map((z) => {
      let s = 0, n = 0;
      J.BANDS.forEach((f, i) => { if (f >= z.lo && f < z.hi && f <= 16000 && meas[i] > -150 && refDb[i] > -150) { s += meas[i] - (refDb[i] + off); n++; } });
      return { id: z.id, name: z.name, d: n ? s / n : NaN };
    });
  }

  function versionChanges(r, prev) {
    const p = prev.summary;
    const row = (label, a, b, unit, d = 2, goodDir = 0) => {
      let delta = a - b;
      if (Math.abs(delta) < 0.5 * Math.pow(10, -d)) delta = 0;
      const cls = !isFinite(delta) || Math.abs(delta) < 0.05 ? '' : goodDir === 0 ? 'chg' : (delta * goodDir > 0 ? 'better' : 'worse');
      return h('span', { class: 'chip ' + cls, title: J.termTip(label) || null }, label + ' ', h('b', { text: isFinite(delta) ? (delta > 0 ? '+' : '') + delta.toFixed(d) + unit : '–' }));
    };
    const zones = zoneDeltas(r.bands, p.bands.map((b) => b.total));
    return h('div', { class: 'changes' },
      h('h3', null, `Changes since v${prev.version}` + (p.bounce != null ? ` (bounce ${p.bounce})` : ''), h('small', { text: 'this version minus the previous one' })),
      h('div', { class: 'platforms' },
        row('Integrated', r.integratedLufs, p.integratedLufs, ' LU'),
        row('True peak', r.truePeakDb, p.truePeakDb, ' dB', 2),
        row('PLR', r.plr, p.plr, ' dB'),
        row('LRA', r.lra, p.lra, ' LU'),
        row('Correlation', r.correlation, p.correlation, '', 2),
        row('Low-end side', Math.max(-40, r.lowSideDb), Math.max(-40, p.lowSideDb), ' dB', 2, -1)),
      h('div', { class: 'platforms' }, zones.map((z) => h('span', { class: 'chip' + (Math.abs(z.d) >= 1 ? ' chg' : '') }, z.name + ' ', h('b', { text: isFinite(z.d) ? (z.d > 0 ? '+' : '') + z.d.toFixed(2) + ' dB' : '–' })))),
    );
  }

  /**
   * Render a full report into `box`.
   * opts: { media: () => element|null for playhead, onSeek(frac), prev: saved analysis {version, summary},
   *         note: footer text }
   */
  function renderReport(r, box = $('#report'), opts = {}) {
    $$('canvas', box).forEach((c) => { chartRO.unobserve(c); chartDraws.delete(c); });
    box.innerHTML = '';
    const tpCls = r.truePeakDb > 0 ? 'bad' : r.truePeakDb > -1 ? 'warn' : '';
    box.append(h('div', { class: 'stats' },
      stat('Integrated', fmt(r.integratedLufs), 'LUFS'),
      stat(opts.lossy ? `True peak (${opts.lossy})` : 'True peak', fmt(r.truePeakDb, 2), 'dBTP', opts.lossy ? '' : tpCls),
      stat('Max short-term', fmt(r.maxShortTerm), 'LUFS'),
      stat('Loudness range', fmt(r.lra), 'LU'),
      stat('PLR', fmt(r.plr), 'dB', r.plr < 7 ? 'warn' : ''),
      stat('Crest factor', fmt(r.crestDb), 'dB'),
      stat('Correlation', fmt(r.correlation, 2), '', r.correlation < 0 ? 'bad' : r.correlation < 0.3 ? 'warn' : ''),
      stat('Clipping', String(r.overs || r.clipEvents), r.overs ? 'overs' : 'events', r.overs ? 'bad' : r.clipEvents > 3 ? 'warn' : ''),
    ));
    box.append(h('div', { class: 'platforms' }, J.PLATFORMS.map((p) => {
      const d = p.lufs - r.integratedLufs;
      return h('span', { class: 'chip' }, `${p.name} `, h('b', { text: isFinite(d) ? (d > 0 ? '+' : '') + d.toFixed(2) + ' dB' : '–' }));
    }), h('span', { class: 'chip', text: 'gain each platform applies for loudness normalisation' })));

    if (opts.prev) box.append(versionChanges(r, opts.prev));

    box.append(h('h3', { style: 'margin-top:22px', text: 'Findings' }));
    box.append(h('ul', { class: 'findings' }, buildFindings(r, opts).map((f) => h('li', { class: f.sev }, h('div', null, f.text, f.tip ? h('span', { class: 'tip', text: f.tip }) : null)))));

    const T = targetCurve();
    const tonal = h('canvas', { class: 'chart' });
    const ms = h('canvas', { class: 'chart' });
    const prevSum = opts.prev ? opts.prev.summary : null;
    box.append(h('div', { class: 'two-col', style: 'margin-top:22px' },
      h('div', null,
        h('h3', null, 'Tonal balance', h('small', { text: `vs ${T.label === 'reference' ? 'reference' : (T.name || 'alt rock').toLowerCase()} target · ${DETAIL_LABEL[detail()]}` })),
        tonal,
        h('div', { class: 'legend' }, h('span', null, h('i', { style: `background:${COLORS.teal}` }), 'this track'), h('span', null, h('i', { style: 'background:rgba(229,238,238,.6)' }), 'target ± tolerance'), h('span', null, h('i', { style: `background:${COLORS.warn}` }), 'outside tolerance'), prevSum ? h('span', null, h('i', { style: `background:${COLORS.side}` }), `v${opts.prev.version}` + (prevSum.fineTotal || detail() === 3 ? '' : ' (1/3 octave: saved before the detail setting)')) : null)),
      h('div', null,
        h('h3', null, 'Mid / Side spectrum', h('small', { text: `side ${fmtSide(r.sideDb)} · <120 Hz ${fmtSide(r.lowSideDb)} · ${DETAIL_LABEL[detail()]}` })),
        ms,
        h('div', { class: 'legend' }, h('span', null, h('i', { style: `background:${COLORS.teal}` }), 'mid (centre)'), h('span', null, h('i', { style: `background:${COLORS.side}` }), 'side (stereo)'), h('span', null, h('i', { style: 'background:rgba(248,113,113,.5)' }), 'keep mono zone')))));
    chart(tonal, drawTonal(r, prevSum));
    chart(ms, drawMS(r));

    const sc = h('canvas', { class: 'chart tall spectro', title: 'Click to jump to this point' });
    const lc = h('canvas', { class: 'chart short', title: 'Click to jump to this point' });
    box.append(h('h3', { style: 'margin-top:22px' }, 'Spectrogram', h('small', { text: 'Build-up over time. Bright horizontal bands that persist are resonances. Click to jump there.' })), sc, lc);
    const img = spectroImage(r.spectrogram);
    const entry = { sc, lc, img, r, media: opts.media, drawnAt: -2 };
    liveCharts.push(entry);
    const redraw = () => { drawSpectro(sc, img, r, opts.media); drawLoudCurve(lc, r, opts.media); };
    chartDraws.set(sc, redraw); chartRO.observe(sc);
    requestAnimationFrame(redraw);
    if (opts.onSeek) {
      sc.addEventListener('click', (e) => opts.onSeek(chartFrac(e)));
      lc.addEventListener('click', (e) => opts.onSeek(chartFrac(e)));
    }

    if (r.resonances.length) {
      box.append(h('h3', { style: 'margin-top:22px' }, 'Resonance / build-up candidates', h('small', { text: 'Narrow peaks standing out of the long-term spectrum' })));
      box.append(h('table', { class: 'res' },
        h('thead', null, h('tr', null, h('th', { text: 'Frequency' }), h('th', { text: 'Above neighbours' }), h('th', { text: 'Width (Q)' }), h('th', { text: 'Zone' }), h('th', { text: '' }))),
        h('tbody', null, r.resonances.map((p) => {
          const z = J.ZONES.find((x) => x.id === p.zone);
          const sb = J.SOLO_BANDS.find((b) => p.f >= b.lo && p.f < b.hi);
          return h('tr', null,
            h('td', { class: 'mono', text: p.f >= 1000 ? (p.f / 1000).toFixed(2) + ' kHz' : p.f + ' Hz' }),
            h('td', { class: 'mono', text: '+' + p.excess.toFixed(2) + ' dB' }),
            h('td', { class: 'mono', text: p.q.toFixed(1) }),
            h('td', { text: z ? z.name : '' }),
            h('td', null, sb && ctx.selectSolo ? h('button', { class: 'btn small', text: `Solo ${sb.label}`, onclick: () => ctx.selectSolo(sb.id) }) : null));
        }))));
    }
    box.append(h('p', { class: 'hint', style: 'margin-top:14px', text: opts.note || ctx.note || 'The analysis runs in your browser on the uploaded MP3. Targets are a guide, so trust your ears and your references.' }));
  }

  return {
    alignOffset, DETAIL_LABEL, specOf, targetAt, matchOffset, buildFindings, chart, chartDraws, chartRO, LOGX, freqAxis, dbAxis, polyline,
    drawTonalCurves, drawTonal, drawMS, drawPlayheads, stat, summarize, zoneDeltas, versionChanges, renderReport,
  };
  };
})();
