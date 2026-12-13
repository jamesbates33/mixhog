/* Shared live meters: loudness from 100 ms segments, the real-time EQ display, stereo scope,
   loudness history and the low-end needles. Used by the site (app.js) and the MixHog plugin,
   so both show the same numbers. Loaded after bands.js and report.js. */
(function () {
  'use strict';
  const J = window.JAMBI;
  const { $, h, fmt, fmtSide, clamp, dbp, css, COLORS, fitCanvas } = J.ui;

  /**
   * ctx: { R: makeReport() result, targetCurve(), detail(), playing() -> bool,
   *        msView() -> bool (EQ shows mid + side), showTarget() -> bool }
   */
  // ======================================================================= band match preview
  // "What would this band sound like on target?": bell filters at the 1/3-octave bands of a zone,
  // fitted so the summed response equals target − mix there (and stays flat just outside), plus a
  // level correction so the change isn't heard as simply louder. Monitoring only. The site (Web
  // Audio peaking filters) and the plugin (jambi::MatchEq, the same RBJ peaking biquad) both run
  // exactly these filters.
  const MATCH_Q = Math.sqrt(Math.pow(2, 1 / 3)) / (Math.pow(2, 1 / 3) - 1);   // 1/3 octave ≈ 4.32
  const MATCH_MAX = 9;        // dB per band, either way
  const MATCH_FS = 48000;     // design rate for the fit (the response shape barely moves with fs)
  // magnitude (dB) at f of an RBJ peaking filter (fc, Q, gain dB) at fs
  function peakDb(f, fc, q, g, fs = MATCH_FS) {
    if (!g) return 0;
    const A = Math.pow(10, g / 40), w0 = 2 * Math.PI * Math.min(fc, fs * 0.49) / fs, al = Math.sin(w0) / (2 * q), c = Math.cos(w0);
    const b0 = 1 + al * A, b1 = -2 * c, b2 = 1 - al * A, a0 = 1 + al / A, a1 = -2 * c, a2 = 1 - al / A;
    const w = 2 * Math.PI * Math.min(f, fs * 0.49) / fs, cw = Math.cos(w), c2 = Math.cos(2 * w), sw = Math.sin(w), s2 = Math.sin(2 * w);
    const nr = b0 + b1 * cw + b2 * c2, ni = -(b1 * sw + b2 * s2), dr = a0 + a1 * cw + a2 * c2, di = -(a1 * sw + a2 * s2);
    return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
  }
  /**
   * meas: the mix's level per J.BANDS (dB, any absolute level); T: target curve ({db}); zones: a
   * J.ZONES id, a list of them, or 'all'. Returns { filters: [{f, q, g}], comp (dB), bands: [{f, delta}] } or null.
   */
  J.matchEq = function (meas, T, zones) {
    if (!meas || !T) return null;
    const list = zones === 'all' ? J.ZONES : J.ZONES.filter((x) => [].concat(zones || []).includes(x.id));
    if (!list.length) return null;
    const z = { has: (f) => list.some((x) => f >= x.lo && f < x.hi) };
    let s = 0, n = 0;   // align the target to the mix over 100 Hz – 5 kHz, like the report
    J.BANDS.forEach((f, i) => { if (f >= 100 && f <= 5000 && meas[i] > -150 && T.db[i] > -150) { s += meas[i] - T.db[i]; n++; } });
    const off = n ? s / n : 0;
    const raw = J.BANDS.map((f, i) => (meas[i] > -150 && T.db[i] > -150 ? T.db[i] + off - meas[i] : 0));
    const want = raw;   // both sources are already long averages (full track / since the track started)
    const inZ = J.BANDS.map((f) => z.has(f));
    const idx = J.BANDS.map((f, i) => i).filter((i) => inZ[i]);
    if (!idx.length) return null;
    const goal = J.BANDS.map((f, i) => (inZ[i] ? Math.max(-MATCH_MAX, Math.min(MATCH_MAX, want[i])) : 0));
    // fit: filters at the zone's bands; check the response at those bands and one either side
    const check = J.BANDS.map((f, i) => i).filter((i) => inZ[i] || inZ[i - 1] || inZ[i + 1]);
    const g = idx.map((i) => goal[i]);
    const resp = (k) => idx.reduce((acc, i, j) => acc + peakDb(J.BANDS[k], J.BANDS[i], MATCH_Q, g[j]), 0);
    for (let it = 0; it < 12; it++) {
      const err = check.map((k) => goal[k] - resp(k));
      idx.forEach((i, j) => { g[j] = Math.max(-12, Math.min(12, g[j] + 0.6 * err[check.indexOf(i)])); });
    }
    const filters = idx.map((i, j) => ({ f: J.BANDS[i], q: MATCH_Q, g: Math.round(g[j] * 100) / 100 }));
    // level: the power change of the whole mix through these filters, undone
    let p0 = 0, p1 = 0;
    J.BANDS.forEach((f, k) => {
      if (!(meas[k] > -150)) return;
      const p = Math.pow(10, meas[k] / 10);
      p0 += p; p1 += p * Math.pow(10, filters.reduce((a, x) => a + peakDb(f, x.f, x.q, x.g), 0) / 10);
    });
    const comp = p0 > 0 ? -10 * Math.log10(p1 / p0) : 0;
    return { filters, comp: Math.round(comp * 100) / 100, bands: idx.map((i) => ({ f: J.BANDS[i], delta: goal[i] })) };
  };
  // "63 Hz +3.1 · 80 Hz +2.0 …" for the hint under the buttons
  J.matchPeakDb = peakDb;
  J.matchText = function (m) {
    if (!m) return '';
    const hz = (f) => (f >= 1000 ? (f / 1000) + ' kHz' : f + ' Hz');
    const sgn = (v) => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v).toFixed(1);
    return m.bands.map((b) => `${hz(b.f)} ${sgn(b.delta)}`).join(' · ') + ` dB (level ${sgn(m.comp)} dB)`;
  };
  // the match as one EQ curve (what the preview filters do together, level change left out):
  // a header line, then a canvas the width of the card. Boosts pink like the matched line, cuts blue.
  J.renderMatch = function (el, m, o) {
    if (!m) { el.innerHTML = ''; return; }
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const sgn = (v) => (v > 0.05 ? '+' : v < -0.05 ? '−' : '') + Math.abs(v).toFixed(1);
    const hz = (f) => (f >= 1000 ? +(f / 1000).toFixed(f >= 10000 ? 0 : 1) + 'k' : Math.round(f) + '');
    el.innerHTML = `<div class="mb-head"><b>${esc(o.name)}</b> → ${esc(o.target)}`
      + `<span class="mb-meta">level ${sgn(m.comp)} dB · ${esc(o.source)}</span></div><canvas class="mb-curve"></canvas>`;
    const cv = el.querySelector('canvas'), dpr = window.devicePixelRatio || 1;
    const W = cv.clientWidth || 600, H = cv.clientHeight || 72;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'); g.scale(dpr, dpr);
    const F0 = 20, F1 = 20000, N = Math.max(120, Math.round(W / 2));
    const fs = [], db = [];
    for (let i = 0; i <= N; i++) {
      const f = F0 * Math.pow(F1 / F0, i / N);
      fs.push(f); db.push(m.filters.reduce((a, x) => a + peakDb(f, x.f, x.q, x.g), 0));
    }
    // smooth over 1/3 octave so it reads as an EQ shape, not the ripple between the bells
    const span = Math.max(1, Math.round(N / Math.log2(F1 / F0) / 6)), raw = db.slice();
    for (let i = 0; i <= N; i++) { let a = 0, n = 0; for (let j = Math.max(0, i - span); j <= Math.min(N, i + span); j++) { a += raw[j]; n++; } db[i] = a / n; }
    // rows: boost labels (14 px), the curve, cut labels (14 px), frequency labels (14 px)
    const top = Math.max(3, ...db.map(Math.abs)) * 1.1;
    const padB = 14, lab = 14, mid = (H - padB) / 2, half = mid - lab;
    const X = (f) => Math.log(f / F0) / Math.log(F1 / F0) * W;
    const Y = (d) => mid - d / top * half;
    // grid + frequency labels
    g.font = '10px ui-monospace, monospace'; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = X(f); g.fillStyle = 'rgba(255,255,255,0.05)'; g.fillRect(Math.round(x), 0, 1, H - padB);
      g.fillStyle = 'rgba(160,175,175,0.6)'; g.fillText(hz(f), x, H - 2);
    }
    g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(0, Math.round(mid), W, 1);
    // fills above / below zero, then the line
    const path = () => { g.beginPath(); g.moveTo(0, mid); fs.forEach((f, i) => g.lineTo(X(f), Y(db[i]))); g.lineTo(W, mid); g.closePath(); };
    g.save(); g.beginPath(); g.rect(0, 0, W, mid); g.clip(); path(); g.fillStyle = 'rgba(244,114,182,0.28)'; g.fill(); g.restore();
    g.save(); g.beginPath(); g.rect(0, mid, W, H); g.clip(); path(); g.fillStyle = 'rgba(125,211,252,0.25)'; g.fill(); g.restore();
    g.beginPath(); fs.forEach((f, i) => (i ? g.lineTo(X(f), Y(db[i])) : g.moveTo(X(f), Y(db[i]))));
    g.lineJoin = 'round'; g.lineWidth = 2; g.strokeStyle = '#f472b6'; g.stroke();
    // label the biggest move of each hill / dip (at most 5)
    const peaks = []; let st = 0;
    for (let i = 1; i <= N + 1; i++) {
      if (i > N || Math.sign(db[i]) !== Math.sign(db[st]) || Math.abs(db[i]) < 0.3) {
        let k = st; for (let j = st; j < i && j <= N; j++) if (Math.abs(db[j]) > Math.abs(db[k])) k = j;
        if (Math.abs(db[k]) >= 0.5) peaks.push(k);
        st = i;
      }
    }
    peaks.sort((a, b) => Math.abs(db[b]) - Math.abs(db[a])).slice(0, 5).forEach((k) => {
      const up = db[k] > 0, x = Math.min(W - 44, Math.max(44, X(fs[k])));
      const y = up ? 11 : H - padB - 3;
      g.fillStyle = up ? 'rgba(244,114,182,0.5)' : 'rgba(125,211,252,0.5)'; g.fillRect(Math.round(X(fs[k])), up ? 14 : Y(db[k]), 1, up ? Y(db[k]) - 14 : H - padB - 14 - Y(db[k]));
      const t = `${sgn(db[k])} dB @ ${hz(fs[k])}`;
      g.lineWidth = 3; g.strokeStyle = 'rgba(12,16,17,0.9)'; g.strokeText(t, x, y);
      g.fillStyle = up ? '#f9a8d4' : '#bae6fd'; g.fillText(t, x, y);
    });
    // hover: the value under the mouse
    cv.onmousemove = (e) => {
      const r = cv.getBoundingClientRect(), f = F0 * Math.pow(F1 / F0, (e.clientX - r.left) / r.width);
      cv.title = `${hz(f)}Hz: ${sgn(m.filters.reduce((a, x) => a + peakDb(f, x.f, x.q, x.g), 0))} dB`;
    };
  };

  J.makeLive = function (ctx) {
    const R = ctx.R;
    const detail = () => ctx.detail();

    // ---- loudness meters, fed one 100 ms segment at a time:
    // [K-weighted mean square L, ... R, sample peak, sum L², sum R², sum L·R]
    const meters = {
      segs: [], blocks: [], corr: [], hist: [], peakHold: 0, tpHold: 0, n: 0,
      mom: -Infinity, short: -Infinity, integrated: -Infinity,
      reset() {
        this.segs = []; this.blocks = []; this.corr = []; this.hist = [];
        this.peakHold = 0; this.tpHold = 0; this.mom = this.short = this.integrated = -Infinity; this.n = 0;
      },
      onSegment([zl, zr, pk, ll, rr, lr, tp], playing = ctx.playing()) {
        this.segs.push(zl + zr);
        if (this.segs.length > 30) this.segs.shift();
        this.corr.push([ll, rr, lr]);
        if (this.corr.length > 3) this.corr.shift();
        const avg = (k) => { const a = this.segs.slice(-k); return a.reduce((x, y) => x + y, 0) / a.length; };
        if (this.segs.length >= 4) {
          const m = avg(4);
          this.mom = J.lufsFromPower(m);
          if (playing) this.blocks.push(m);
        }
        this.short = J.lufsFromPower(avg(30));
        if (pk > this.peakHold && playing) this.peakHold = pk;
        if (tp != null && tp > this.tpHold && playing) this.tpHold = tp;
        if (++this.n % 5 === 0) {
          this.integrated = J.gatedLoudness(this.blocks);
          if (playing) { this.hist.push(this.short); if (this.hist.length > 240) this.hist.shift(); }
        }
      },
      correlation() {
        let ll = 0, rr = 0, lr = 0;
        for (const c of this.corr) { ll += c[0]; rr += c[1]; lr += c[2]; }
        return ll > 1e-6 && rr > 1e-6 ? lr / Math.sqrt(ll * rr) : NaN;
      },
    };

    // ---- live band analysis
    const NB = J.BANDS.length;
    const live = {
      tot: new Float64Array(NB), mid: new Float64Array(NB), side: new Float64Array(NB), // instantaneous power
      dTot: new Float64Array(NB).fill(-120), dMid: new Float64Array(NB).fill(-120), dSide: new Float64Array(NB).fill(-120), // ballistic dB
      peak: new Float64Array(NB).fill(-120), peakT: new Float64Array(NB),
      emaTot: new Float64Array(NB), emaMid: new Float64Array(NB), emaSide: new Float64Array(NB), emaTime: 0,
      ltTot: new Float64Array(NB), ltTime: 0,   // long-term average since the last reset (band match)
    };
    let ranges = null, rangesKey = '';
    function bandRanges(binHz, nBins) {
      const key = binHz + ':' + nBins;
      if (key === rangesKey) return ranges;
      rangesKey = key;
      ranges = J.BANDS.map((fc) => {
        const [lo, hi] = J.bandEdges(fc);
        let a = Math.round(lo / binHz), b = Math.round(hi / binHz);
        a = clamp(a, 1, nBins - 1); b = clamp(Math.max(b, a + 1), a + 1, nBins);
        return [a, b];
      });
      return ranges;
    }
    function readBands(P, out, rg) {
      for (let i = 0; i < NB; i++) {
        const [a, b] = rg[i];
        let s = 0;
        for (let k = a; k < b; k++) s += P[k];
        out[i] = s;
      }
    }

    // Live EQ display: same fine grid and grouping as the offline report, at the chosen detail.
    const disp = { res: 0, f: [], dTot: [], dMid: [], dSide: [], peak: [], peakT: [], ema: [] };
    function dispFor(res) {
      if (disp.res === res) return disp;
      const f = J.displayBands(new Float64Array(J.FINE_F.length).fill(1), res).f;
      const arr = (v) => new Float64Array(f.length).fill(v);
      Object.assign(disp, { res, f, dTot: arr(-120), dMid: arr(-120), dSide: arr(-120), peak: arr(-120), peakT: arr(0), ema: arr(0) });
      return disp;
    }

    function ballistic(cur, target, dt, rel) {
      return target > cur ? cur + (target - cur) * 0.7 : Math.max(target, cur - rel * dt);
    }

    // Pm / Ps: one-sided bin powers of the mid and side signals (summed bins = band power)
    function update(Pm, Ps, binHz, dt, playing = ctx.playing()) {
      const nBins = Pm.length;
      const rg = bandRanges(binHz, nBins);
      readBands(Pm, live.mid, rg);
      readBands(Ps, live.side, rg);
      const a = 1 - Math.exp(-dt / 4);
      const ms = ctx.msView();
      {
        const D = dispFor(detail());
        const dm = J.fineDensity(Pm, binHz, nBins), ds = J.fineDensity(Ps, binHz, nBins);
        const dt2 = dm.map((v, i) => v + ds[i]);
        const M = J.displayBands(dm, D.res).v, S = J.displayBands(ds, D.res).v, T = J.displayBands(dt2, D.res).v;
        for (let i = 0; i < D.f.length; i++) {
          D.dTot[i] = ballistic(D.dTot[i], T[i], dt, 28);
          D.dMid[i] = ballistic(D.dMid[i], M[i], dt, 28);
          D.dSide[i] = ballistic(D.dSide[i], S[i], dt, 28);
          const v = ms ? D.dMid[i] : D.dTot[i];
          if (v >= D.peak[i]) { D.peak[i] = v; D.peakT[i] = 1.0; }
          else if (D.peakT[i] > 0) D.peakT[i] -= dt;
          else D.peak[i] = Math.max(v, D.peak[i] - 14 * dt);
          if (playing) D.ema[i] += (Math.pow(10, T[i] / 10) - D.ema[i]) * a;
        }
      }
      for (let i = 0; i < NB; i++) {
        live.tot[i] = live.mid[i] + live.side[i];
        const t = dbp(live.tot[i]);
        live.dTot[i] = ballistic(live.dTot[i], t, dt, 28);
        live.dMid[i] = ballistic(live.dMid[i], dbp(live.mid[i]), dt, 28);
        live.dSide[i] = ballistic(live.dSide[i], dbp(live.side[i]), dt, 28);
        const v = ms ? live.dMid[i] : live.dTot[i];
        if (v >= live.peak[i]) { live.peak[i] = v; live.peakT[i] = 1.0; }
        else if (live.peakT[i] > 0) live.peakT[i] -= dt;
        else live.peak[i] = Math.max(v, live.peak[i] - 14 * dt);
        if (playing) {
          live.emaTot[i] += (live.tot[i] - live.emaTot[i]) * a;
          live.emaMid[i] += (live.mid[i] - live.emaMid[i]) * a;
          live.emaSide[i] += (live.side[i] - live.emaSide[i]) * a;
          live.ltTot[i] += live.tot[i] * dt;
        }
      }
      if (playing) { live.emaTime += dt; live.ltTime += dt; }
    }

    function reset() {
      live.emaTot.fill(0); live.emaMid.fill(0); live.emaSide.fill(0); live.emaTime = 0;
      live.ltTot.fill(0); live.ltTime = 0;
      if (disp.ema.fill) disp.ema.fill(0);
    }
    function clearPeaks() { live.peak.fill(-120); if (disp.peak.fill) disp.peak.fill(-120); }

    // ---- real-time EQ. opts: { showTarget, overlay: [{ spec, color, label }] (extra curves, level-matched),
    //      match: J.matchEq() result (purple line = the average with the match applied),
    //      solo: [{lo, hi}] (bars outside the soloed ranges are dimmed) }
    const EQ_MIN = -72, EQ_MAX = -6;
    function drawEQ(eqCanvas, opts = {}) {
      const { w, h: H, dpr } = fitCanvas(eqCanvas);
      const g = eqCanvas.getContext('2d');
      g.clearRect(0, 0, w, H);
      const padL = 30 * dpr, padR = 8 * dpr, padT = 10 * dpr, padB = 20 * dpr;
      const ih = H - padT - padB, yb = padT + ih;
      const y = (d) => padT + ih * (1 - clamp((d - EQ_MIN) / (EQ_MAX - EQ_MIN), 0, 1));
      // grid: same frequency axis as the report charts
      R.freqAxis(g, padL, w - padR, yb, dpr);
      g.font = `${10 * dpr}px ${css('--mono')}`;
      g.textAlign = 'right'; g.textBaseline = 'middle';
      for (let d = EQ_MAX; d >= EQ_MIN; d -= 12) {
        const yy = Math.round(y(d)) + 0.5;
        g.strokeStyle = COLORS.line; g.lineWidth = 1;
        g.beginPath(); g.moveTo(padL, yy); g.lineTo(w - padR, yy); g.stroke();
        g.fillStyle = COLORS.faint; g.fillText(String(d), padL - 6 * dpr, yy);
      }
      const D = dispFor(detail());
      const n = D.f.length;
      const X = (f) => R.LOGX(f, padL, w - padR);
      const inView = (i) => D.f[i] >= 20 && D.f[i] <= 20000;
      const ms = ctx.msView();
      const vals = ms ? D.dMid : D.dTot;
      const grad = g.createLinearGradient(0, yb, 0, padT);
      grad.addColorStop(0, 'rgba(20,184,166,0.35)');
      grad.addColorStop(0.6, COLORS.teal);
      grad.addColorStop(1, '#99f6e4');
      const halfStep = Math.pow(2, 1 / (2 * D.res));
      const solo = opts.solo && opts.solo.length ? opts.solo : null;
      const heard = (f) => !solo || solo.some((r) => f >= r.lo && f < r.hi);
      if (D.res <= 6) {
        // bars
        for (let i = 0; i < n; i++) {
          if (!inView(i)) continue;
          const xl = X(D.f[i] / halfStep), xr = X(D.f[i] * halfStep);
          const bw = Math.max(2, (xr - xl) * 0.68), x = (xl + xr) / 2 - bw / 2;
          const top = y(vals[i]);
          g.fillStyle = grad;
          g.globalAlpha = heard(D.f[i]) ? 1 : 0.22;
          roundRectTop(g, x, top, bw, yb - top, Math.min(3 * dpr, bw / 2));
          g.globalAlpha = 1;
          if (D.peak[i] > EQ_MIN + 1) { g.fillStyle = 'rgba(229,238,238,0.75)'; g.fillRect(x, y(D.peak[i]) - 1 * dpr, bw, 2 * dpr); }
        }
      } else {
        // fine detail: filled curve + peak-hold line
        const idx = [...Array(n).keys()].filter(inView);
        g.fillStyle = grad; g.beginPath();
        g.moveTo(X(D.f[idx[0]]), yb);
        idx.forEach((i) => g.lineTo(X(D.f[i]), y(vals[i])));
        g.lineTo(X(D.f[idx[idx.length - 1]]), yb); g.closePath(); g.fill();
        if (solo) {   // dim what isn't soloed
          g.fillStyle = 'rgba(10,14,15,0.7)';
          const edges = [20, ...solo.flatMap((r) => [r.lo, r.hi]), 20000];
          for (let k = 0; k < edges.length; k += 2) if (edges[k + 1] > edges[k]) g.fillRect(X(edges[k]), padT, X(edges[k + 1]) - X(edges[k]), ih);
        }
        g.strokeStyle = '#99f6e4'; g.lineWidth = 1.5 * dpr;
        R.polyline(g, idx.map((i) => [X(D.f[i]), y(vals[i])]));
        g.strokeStyle = 'rgba(229,238,238,0.45)'; g.lineWidth = 1 * dpr;
        R.polyline(g, idx.map((i) => [X(D.f[i]), y(Math.max(D.peak[i], EQ_MIN))]));
      }
      const line = (arr) => R.polyline(g, [...Array(n).keys()].filter(inView).map((i) => [X(D.f[i]), y(arr[i])]));
      // side overlay (M/S view)
      if (ms) { g.strokeStyle = COLORS.side; g.lineWidth = 2 * dpr; line(D.dSide); }
      const labels = [];
      const meas = Array.from(D.ema, dbp);
      const haveAvg = live.emaTime > 1.5;
      // extra curves (e.g. the reference), level-matched to the 4 s average when there is one
      (opts.overlay || []).forEach((c) => {
        if (!c || !c.spec) return;
        const o = haveAvg ? R.matchOffset(D.f, meas, c.spec.f, c.spec.total) : (c.offset || 0);
        g.strokeStyle = c.color; g.lineWidth = 1.5 * dpr; g.setLineDash([2 * dpr, 2 * dpr]);
        line(D.f.map((f) => J.interpLog(c.spec.f, c.spec.total, f) + o)); g.setLineDash([]);
        if (c.label) labels.push(c.label);
      });
      // target overlay
      if (opts.showTarget && haveAvg) {
        const T = R.targetAt(D.f);
        const off = R.alignOffset(meas, T.db, D.f);
        const idx = [...Array(n).keys()].filter(inView);
        g.fillStyle = 'rgba(229,238,238,0.06)'; g.beginPath();
        idx.forEach((i, k) => { const yy = y(T.db[i] + off + T.tol[i]); k ? g.lineTo(X(D.f[i]), yy) : g.moveTo(X(D.f[i]), yy); });
        [...idx].reverse().forEach((i) => g.lineTo(X(D.f[i]), y(T.db[i] + off - T.tol[i])));
        g.closePath(); g.fill();
        g.setLineDash([5 * dpr, 4 * dpr]); g.strokeStyle = 'rgba(229,238,238,0.55)'; g.lineWidth = 1.5 * dpr;
        line(T.db.map((v) => v + off)); g.setLineDash([]);
        // long-term average of this playback
        g.strokeStyle = COLORS.warn; g.lineWidth = 1.5 * dpr; line(meas);
        labels.unshift(`- - ${T.label} target   — 4 s average`);
        if (ms) labels.push('— side');
      }
      // band match: the 4 s average as it sounds with the match applied, and the change shaded
      if (opts.match && haveAvg) {
        const m = opts.match, idx = [...Array(n).keys()].filter(inView);
        const after = D.f.map((f, i) => meas[i] + m.filters.reduce((a, x) => a + J.matchPeakDb(f, x.f, x.q, x.g), 0) + m.comp);
        const MATCH = '#f472b6';   // pink: apart from the teal bars, amber average and violet side line
        g.fillStyle = 'rgba(244,114,182,0.16)'; g.beginPath();
        idx.forEach((i, k) => (k ? g.lineTo(X(D.f[i]), y(after[i])) : g.moveTo(X(D.f[i]), y(after[i]))));
        [...idx].reverse().forEach((i) => g.lineTo(X(D.f[i]), y(meas[i])));
        g.closePath(); g.fill();
        if (!opts.showTarget) { g.strokeStyle = COLORS.warn; g.lineWidth = 1.5 * dpr; line(meas); }
        // dark halo under the line so it reads on top of bright bars
        g.lineJoin = 'round';
        g.strokeStyle = 'rgba(10,14,15,0.85)'; g.lineWidth = 4.5 * dpr; line(after);
        g.strokeStyle = MATCH; g.lineWidth = 2.5 * dpr; line(after);
        g.lineJoin = 'miter';
        labels.push({ text: '— matched', color: MATCH });
      }
      if (!(opts.showTarget && haveAvg) && ms) {
        labels.push(D.res <= 6 ? 'bars = mid   line = side' : 'fill = mid   line = side');
      }
      if (labels.length) {
        // right to left, so a label can carry its line's colour ({text, color})
        g.textAlign = 'right'; g.textBaseline = 'top'; g.font = `${10 * dpr}px ${css('--font')}`;
        const base = opts.showTarget && haveAvg ? COLORS.muted : COLORS.side;
        let x = w - padR - 4 * dpr;
        [...labels].reverse().forEach((l) => {
          const t = typeof l === 'string' ? l : l.text;
          g.fillStyle = (typeof l === 'object' && l.color) || base;
          g.fillText(t, x, padT + 2 * dpr);
          x -= g.measureText(t + '   ').width;
        });
      }
    }

    function roundRectTop(g, x, y, w, hh, r) {
      if (hh <= 0) return;
      r = Math.min(r, hh);
      g.beginPath();
      g.moveTo(x, y + hh); g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y);
      g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r); g.lineTo(x + w, y + hh);
      g.closePath(); g.fill();
    }

    // ---- stereo scope (L/R time-domain samples)
    function drawScope(scope, L, R2) {
      const { w, h: H, dpr } = fitCanvas(scope);
      const g = scope.getContext('2d');
      g.fillStyle = 'rgba(15,21,23,0.32)';
      g.fillRect(0, 0, w, H);
      const cxp = w / 2, cyp = H / 2, sc = Math.min(w, H) * 0.42;
      g.strokeStyle = 'rgba(92,111,113,0.35)'; g.lineWidth = 1;
      g.beginPath();
      g.moveTo(cxp, cyp - sc); g.lineTo(cxp, cyp + sc);
      g.moveTo(cxp - sc * 0.7071, cyp - sc * 0.7071); g.lineTo(cxp + sc * 0.7071, cyp + sc * 0.7071);
      g.moveTo(cxp + sc * 0.7071, cyp - sc * 0.7071); g.lineTo(cxp - sc * 0.7071, cyp + sc * 0.7071);
      g.stroke();
      g.fillStyle = COLORS.faint; g.font = `${10 * dpr}px ${css('--mono')}`; g.textAlign = 'center';
      g.fillText('M', cxp, cyp - sc - 4 * dpr);
      g.fillText('L', cxp - sc * 0.78, cyp - sc * 0.78);
      g.fillText('R', cxp + sc * 0.78, cyp - sc * 0.78);
      g.fillStyle = 'rgba(45,212,191,0.55)';
      const s = 1.5 * dpr;
      for (let i = 0; i < L.length; i += 2) {
        const x = (R2[i] - L[i]) * 0.7071, yv = (L[i] + R2[i]) * 0.7071;
        g.fillRect(cxp + x * sc - s / 2, cyp - yv * sc - s / 2, s, s);
      }
    }

    function drawLufsHist(lufsHist) {
      const { w, h: H, dpr } = fitCanvas(lufsHist);
      const g = lufsHist.getContext('2d');
      g.clearRect(0, 0, w, H);
      const lo = -30, hi = -4;
      const y = (v) => H * (1 - clamp((v - lo) / (hi - lo), 0, 1));
      g.font = `${9 * dpr}px ${css('--mono')}`; g.textBaseline = 'middle'; g.textAlign = 'left';
      [[-14, 'Spotify −14'], [-9, '−9']].forEach(([v, t]) => {
        g.strokeStyle = COLORS.line; g.setLineDash([3 * dpr, 3 * dpr]); g.beginPath(); g.moveTo(0, y(v)); g.lineTo(w, y(v)); g.stroke(); g.setLineDash([]);
        g.fillStyle = COLORS.faint; g.fillText(t, 4 * dpr, y(v) - 7 * dpr);
      });
      const hs = meters.hist;
      if (hs.length > 1) {
        g.strokeStyle = COLORS.teal; g.lineWidth = 1.5 * dpr; g.beginPath();
        const step = w / 239;
        hs.forEach((v, i) => { const x = w - (hs.length - 1 - i) * step, yy = y(isFinite(v) ? v : lo); i ? g.lineTo(x, yy) : g.moveTo(x, yy); });
        g.stroke();
      }
    }

    function setNeedle(id, dev, tol) {
      const n = $('#' + id + '-needle'), num = $('#' + id + '-num'), ok = $('#' + id + '-ok');
      if (!n || !num) return;
      if (ok) { ok.style.left = (50 - tol / 24 * 100) + '%'; ok.style.width = (tol / 12 * 100) + '%'; }
      if (!isFinite(dev)) { num.textContent = '–'; n.style.left = '50%'; n.style.background = COLORS.faint; return; }
      num.textContent = fmt(dev, 2, true) + ' dB';
      n.style.left = clamp(50 + dev / 24 * 100, 0, 100) + '%';
      n.style.background = Math.abs(dev) > tol * 1.6 ? COLORS.bad : Math.abs(dev) > tol ? COLORS.warn : COLORS.teal;
    }

    function zoneDeviation(measDb, T, off, lo, hi) {
      let s = 0, t = 0, n = 0;
      J.BANDS.forEach((f, i) => { if (f >= lo && f < hi) { s += measDb[i] - (T.db[i] + off); t += T.tol[i]; n++; } });
      return n ? [s / n, t / n] : [NaN, 3];
    }

    // Fills the readouts by element id (m-short, m-int, m-mom, m-peak, m-tp, corr-*, sub-*, bass-*, mud-*, width-*)
    function updateReadouts() {
      const setV = (id, v, unit, cls) => { const el = $('#' + id); if (!el) return; el.innerHTML = ''; el.append(isFinite(v) ? fmt(v) : '–'); if (isFinite(v) && unit) el.append(h('small', { text: unit })); el.className = 'v' + (cls ? ' ' + cls : ''); };
      setV('m-short', meters.short > -70 ? meters.short : NaN, 'LUFS');
      setV('m-int', meters.integrated, 'LUFS');
      setV('m-mom', meters.mom > -70 ? meters.mom : NaN, 'LUFS');
      const pk = meters.peakHold > 0 ? 20 * Math.log10(meters.peakHold) : NaN;
      setV('m-peak', pk, 'dBFS', pk > -0.1 ? 'bad' : pk > -1 ? 'warn' : '');
      const tp = meters.tpHold > 0 ? 20 * Math.log10(meters.tpHold) : NaN;
      setV('m-tp', tp, 'dBTP', tp > 0 ? 'bad' : tp > -1 ? 'warn' : '');
      const c = meters.correlation();
      const cnum = $('#corr-num'), cn = $('#corr-needle');
      if (cnum && cn) {
        cnum.textContent = isFinite(c) ? fmt(c, 2) : '–';
        cn.style.left = (isFinite(c) ? (c + 1) / 2 * 100 : 50) + '%';
        cn.style.background = !isFinite(c) ? COLORS.faint : c < 0 ? COLORS.bad : c < 0.3 ? COLORS.warn : COLORS.teal;
      }
      const wnum = $('#width-num'), wn = $('#width-needle');
      if (live.emaTime > 2) {
        const T = ctx.targetCurve();
        const meas = Array.from(live.emaTot, dbp);
        const off = R.alignOffset(meas, T.db);
        const [ds, ts] = zoneDeviation(meas, T, off, 20, 56);
        const [dbs, tb] = zoneDeviation(meas, T, off, 56, 140);
        const [dm, tm] = zoneDeviation(meas, T, off, 140, 450);
        setNeedle('sub', ds, ts); setNeedle('bass', dbs, tb); setNeedle('mud', dm, tm);
        let sm = 0, ss = 0;
        J.BANDS.forEach((f, i) => { if (f <= 100) { sm += live.emaMid[i]; ss += live.emaSide[i]; } });
        const wdb = dbp(ss) - dbp(sm);
        // with a reference as the target, aim for its low-end width (±3 dB) instead of the fixed limits
        const refW = T.ref && isFinite(T.ref.lowSideDb) ? Math.max(-30, T.ref.lowSideDb) : NaN;
        const wok = $('#width-ok');
        if (wok) {
          if (isFinite(refW)) { wok.style.left = clamp((refW - 3 + 30) / 30 * 100, 0, 100) + '%'; wok.style.width = (6 / 30 * 100) + '%'; }
          else { wok.style.left = '0'; wok.style.width = '40%'; }
        }
        if (wnum && wn) {
          wnum.textContent = sm > 1e-12 ? fmtSide(wdb) + (isFinite(refW) ? ` (ref ${fmtSide(refW)})` : '') : '–';
          wn.style.left = clamp((wdb + 30) / 30 * 100, 0, 100) + '%';
          wn.style.background = isFinite(refW)
            ? (Math.abs(wdb - refW) > 6 ? COLORS.bad : Math.abs(wdb - refW) > 3 ? COLORS.warn : COLORS.teal)
            : (wdb > -8 ? COLORS.bad : wdb > -14 ? COLORS.warn : COLORS.teal);
        }
      } else {
        ['sub', 'bass', 'mud'].forEach((id) => setNeedle(id, NaN, 3));
        if (wnum) wnum.textContent = '–';
      }
    }

    // long-term level per band since the last reset (dB), or null before a few seconds have played
    function longTermDb(minSec = 5) {
      if (live.ltTime < minSec) return null;
      return Array.from(live.ltTot, (p) => dbp(p / live.ltTime));
    }

    return { meters, live, disp, dispFor, update, reset, clearPeaks, drawEQ, drawScope, drawLufsHist, updateReadouts, longTermDb, EQ_MIN, EQ_MAX };
  };
})();
