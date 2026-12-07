/* MixHog: Overlap tab. Compares this track (A, the plugin's input) with the sidechain (B):
   overlaid spectra, an overlap meter per band, cut suggestions from who "owns" each band, and a
   clash-over-time heatmap. The plugin only measures B; A passes through untouched.

   The masking model is the one from the site's old Stems tab (analysis-worker.js clash()):
   1/6-octave bands; a masker spreads to its neighbours (-2.5 dB/band upward, -5 dB/band downward,
   -6 dB offset), and a band of the other signal "loses" 10*log10(1 + threshold / power) dB (capped
   at 15). Here it runs live on smoothed band powers instead of on a bounced stem.

   Usage (plugin.js): const ov = JAMBI.makeOverlap({ el, state, save, toast });
   ov.update(A, B, binHz, dt, playing) per frame, ov.status(sc) with { connected, level }. */
(() => {
  'use strict';
  const J = window.JAMBI;
  const { h, fitCanvas, COLORS, css } = J.ui;

  // ---- bands: 1/6 octave, 31.5 Hz .. 16 kHz (as the masking model)
  const BANDS = (() => { const b = []; for (let i = 0; ; i++) { const f = 31.5 * Math.pow(2, i / 6); if (f > 16200) break; b.push(f); } return b; })();
  const NB = BANDS.length;
  const EDGE = Math.pow(2, 1 / 12);

  // ---- masking spread (dB per band) and the loss cap, from clash()
  const UP = -2.5, DOWN = -5, OFFSET = -6, SPAN = 12, CAP = 15;
  const KERNEL = new Float64Array(2 * SPAN + 1);
  for (let d = -SPAN; d <= SPAN; d++) KERNEL[d + SPAN] = Math.pow(10, ((d >= 0 ? UP * d : DOWN * -d) + OFFSET) / 10);

  // ---- roles: how much each kind of part "owns" a frequency (0..1), as [Hz, weight] points
  const ROLES = {
    bass:    { name: 'Bass',        pts: [[30, 0.9], [50, 1], [120, 1], [250, 0.6], [500, 0.35], [1200, 0.3], [3000, 0.1], [16000, 0]] },
    kick:    { name: 'Kick',        pts: [[30, 0.7], [50, 1], [90, 1], [160, 0.4], [400, 0.1], [2500, 0.45], [5000, 0.3], [16000, 0.05]] },
    drums:   { name: 'Drums',       plural: true, pts: [[30, 0.5], [60, 0.7], [120, 0.6], [220, 0.6], [500, 0.3], [1200, 0.3], [3500, 0.55], [8000, 0.8], [16000, 0.8]] },
    guitars: { name: 'Guitars',     plural: true, pts: [[30, 0], [80, 0.1], [150, 0.45], [300, 0.85], [700, 0.95], [1600, 0.9], [3000, 0.7], [6000, 0.4], [16000, 0.15]] },
    vocals:  { name: 'Vocals',      plural: true, pts: [[30, 0], [100, 0.1], [200, 0.4], [500, 0.55], [1000, 0.7], [2000, 0.95], [3500, 1], [6000, 0.75], [10000, 0.5], [16000, 0.35]] },
    keys:    { name: 'Keys / synth', plural: true, pts: [[30, 0.2], [100, 0.35], [300, 0.6], [1000, 0.6], [3000, 0.5], [8000, 0.4], [16000, 0.3]] },
    other:   { name: 'Other',       pts: [[30, 0.5], [16000, 0.5]] },
  };
  function weight(role, f) {
    const p = (ROLES[role] || ROLES.other).pts, lf = Math.log(f);
    if (f <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) if (f <= p[i][0]) {
      const t = (lf - Math.log(p[i - 1][0])) / (Math.log(p[i][0]) - Math.log(p[i - 1][0]));
      return p[i - 1][1] + t * (p[i][1] - p[i - 1][1]);
    }
    return p[p.length - 1][1];
  }

  // "150 Hz", "4.5 kHz"; ranges share the unit: "119–189 Hz", "2.1–9.6 kHz", "800 Hz–2.1 kHz"
  const fmtF = (f) => (f >= 1000 ? `${+(f / 1000).toFixed(f >= 10000 ? 0 : 1)} kHz` : `${Math.round(f)} Hz`);
  const fmtRange = (lo, hi) => (lo >= 1000 ? `${+(lo / 1000).toFixed(1)}–${fmtF(hi)}` : hi < 1000 ? `${Math.round(lo)}–${fmtF(hi)}` : `${fmtF(lo)}–${fmtF(hi)}`);
  const fmtHz = (f) => (f >= 1000 ? (f / 1000).toFixed(f >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k' : String(Math.round(f)));
  const db = (p) => 10 * Math.log10(Math.max(p, 1e-12));

  J.makeOverlap = function makeOverlap(opts) {
    const { el, state, save, toast } = opts; // state: { roleA, roleB, override: { band: 'A'|'B'|'shared' } }
    state.roleA = state.roleA || 'bass';
    state.roleB = state.roleB || 'guitars';
    state.override = state.override || {};

    // smoothed band powers: fast (display, ~0.25 s) and slow (decisions, ~4 s)
    const fastA = new Float64Array(NB), fastB = new Float64Array(NB), slowA = new Float64Array(NB), slowB = new Float64Array(NB);
    let seen = 0; // seconds of signal averaged into slow
    const heat = []; // [{ v: Float32Array(NB) }], newest last, one per 100 ms
    const HEAT_SECONDS = 30;
    let heatAcc = 0, heatCol = new Float32Array(NB), heatN = 0;
    let sc = { connected: false, level: 0 };

    // ---- DOM
    const roleSel = (key, label) => {
      const s = h('select', { class: 'text-in', 'aria-label': label });
      Object.entries(ROLES).forEach(([id, r]) => s.append(h('option', { value: id, text: r.name })));
      s.value = state[key];
      s.addEventListener('change', () => { state[key] = s.value; save(); drawAll(); });
      return s;
    };
    const status = h('div', { class: 'ov-status' });
    const cSpec = h('canvas', { class: 'chart ov-spec' });
    const cMeter = h('canvas', { class: 'chart ov-meter', title: 'Click a band to set who owns it' });
    const cHeat = h('canvas', { class: 'chart ov-heat' });
    const sugg = h('ul', { class: 'ov-sugg' });
    const reset = h('button', { class: 'btn small', type: 'button', text: 'Reset averages', onclick: () => { slowA.fill(0); slowB.fill(0); seen = 0; heat.length = 0; drawAll(); } });
    const resetOwners = h('button', { class: 'btn small', type: 'button', text: 'Clear band overrides', onclick: () => { state.override = {}; save(); drawAll(); } });
    el.append(
      h('div', { class: 'card panel' }, h('h3', null, 'Overlap', h('small', { text: 'this track (A) vs the sidechain (B)' })), status,
        h('div', { class: 'row ov-roles' },
          h('label', { class: 'field' }, h('span', { class: 'ov-key a' }, 'A'), ' This track is ', roleSel('roleA', 'What this track is')),
          h('label', { class: 'field' }, h('span', { class: 'ov-key b' }, 'B'), ' The sidechain is ', roleSel('roleB', 'What the sidechain is')))),
      h('div', { class: 'card panel' }, h('h3', null, 'Spectra', h('small', { text: 'A and B, shaded where they clash' })), cSpec),
      h('div', { class: 'card panel' }, h('h3', null, 'Overlap per band', h('small', { text: 'how buried each band\'s owner is (dB), last ~4 s · strip below = owner · click a band to change it' })), cMeter,
        h('div', { class: 'row', style: 'gap:8px;margin-top:8px' }, reset, resetOwners)),
      h('div', { class: 'card panel' }, h('h3', null, 'Suggestions', h('small', { text: 'from the last ~4 s; play a busy section' })), sugg),
      h('div', { class: 'card panel' }, h('h3', null, 'Clash over time', h('small', { text: `last ${HEAT_SECONDS} s · low notes at the bottom` })), cHeat));

    // ---- maths
    function bandPowers(bins, binHz, out) {
      for (let b = 0; b < NB; b++) {
        const lo = Math.max(1, Math.floor(BANDS[b] / EDGE / binHz)), hi = Math.max(lo + 1, Math.min(bins.length, Math.ceil(BANDS[b] * EDGE / binHz)));
        let s = 0; for (let k = lo; k < hi; k++) s += bins[k];
        out[b] = s;
      }
    }
    // a band counts when it's within 35 dB of that signal's strongest band and above the floor
    function active(P) {
      let mx = 0; for (let b = 0; b < NB; b++) if (P[b] > mx) mx = P[b];
      const gate = Math.max(mx * Math.pow(10, -3.5), 1e-10);
      return Array.from(P, (p) => p > gate);
    }
    function threshold(P) {
      const T = new Float64Array(NB);
      for (let b = 0; b < NB; b++) { let acc = 0; for (let d = -SPAN; d <= SPAN; d++) { const j = b - d; if (j >= 0 && j < NB) acc += P[j] * KERNEL[d + SPAN]; } T[b] = acc; }
      return T;
    }
    /** per band: lossA (A buried by B), lossB (B buried by A), dB; 0 where either is quiet */
    function overlap(PA, PB) {
      const TA = threshold(PA), TB = threshold(PB), aA = active(PA), aB = active(PB);
      const lossA = new Float32Array(NB), lossB = new Float32Array(NB);
      for (let b = 0; b < NB; b++) {
        if (!aA[b] || !aB[b]) continue;
        lossA[b] = Math.min(CAP, 10 * Math.log10(1 + TB[b] / PA[b]));
        lossB[b] = Math.min(CAP, 10 * Math.log10(1 + TA[b] / PB[b]));
      }
      return { lossA, lossB };
    }
    /** how much a signal has in each band, 0..1: 1 within 6 dB of its loudest band, 0 at 30 dB below */
    function significance(P) {
      let mx = 0; for (let b = 0; b < NB; b++) if (P[b] > mx) mx = P[b];
      const top = db(mx);
      return Array.from(P, (p) => Math.max(0, Math.min(1, (db(p) - (top - 30)) / 24)));
    }
    /** The actionable clash per band: the band's owner buried by the other part, weighted by how
        much the owner actually has there (shared bands: both buried). A non-owner sitting under the
        owner is normal mixing, not a clash. */
    function clash(PA, PB) {
      const { lossA, lossB } = overlap(PA, PB), sA = significance(PA), sB = significance(PB);
      const v = new Float32Array(NB), own = [];
      for (let b = 0; b < NB; b++) {
        const o = owner(b); own.push(o);
        v[b] = o === 'A' ? lossA[b] * sA[b] : o === 'B' ? lossB[b] * sB[b] : Math.min(lossA[b] * sA[b], lossB[b] * sB[b]);
      }
      return { v, own, lossA, lossB };
    }
    /** owner of a band: 'A', 'B' or 'shared' (roles, unless overridden) */
    function owner(b) {
      const o = state.override[b];
      if (o) return o;
      const wa = weight(state.roleA, BANDS[b]), wb = weight(state.roleB, BANDS[b]);
      return wa - wb > 0.15 ? 'A' : wb - wa > 0.15 ? 'B' : 'shared';
    }
    const roleOf = (k) => ROLES[state[k === 'A' ? 'roleA' : 'roleB']];
    const roleName = (k) => roleOf(k).name;
    const owns = (k) => `${roleName(k)} ${roleOf(k).plural ? 'own' : 'owns'}`;

    function suggestions() {
      if (seen < 2) return [{ text: 'Play the song (a busy section) for a few seconds.' }];
      const { v, own } = clash(slowA, slowB);
      // per band: who should give way (the non-owner; shared: either), and how much
      // (Array.from: .map on a Float32Array would make another Float32Array and lose the objects)
      const cut = Array.from(v, (x, b) => (x >= 3 ? { who: own[b] === 'A' ? 'B' : own[b] === 'B' ? 'A' : 'both', loss: x } : null));
      const out = [];
      for (let b = 0; b < NB; b++) {
        if (!cut[b]) continue;
        let e = b, worst = cut[b].loss;
        while (e + 1 < NB && cut[e + 1] && cut[e + 1].who === cut[b].who) { e++; worst = Math.max(worst, cut[e].loss); }
        const lo = BANDS[b] / EDGE, hi = BANDS[e] * EDGE, oct = Math.log2(hi / lo), fc = Math.sqrt(lo * hi);
        // bell width for the range; never narrower than Q 4 (surgical notches don't suit buses)
        const q = Math.min(4, Math.sqrt(Math.pow(2, oct)) / (Math.pow(2, oct) - 1));
        const amt = Math.max(1.5, Math.min(6, Math.round((worst - 1) * 2) / 2));
        const range = fmtRange(lo, hi);
        let text;
        if (cut[b].who === 'both') text = `${roleName('A')} and ${roleName('B')} fight at ${range}: cut one of them about ${amt} dB around ${fmtF(fc)} (bell, Q ≈ ${q.toFixed(1)}), or give each a different slice of it.`;
        else {
          const giver = cut[b].who, ownerK = giver === 'A' ? 'B' : 'A';
          text = `Cut ${roleName(giver)} (${giver}) about ${amt} dB around ${fmtF(fc)} (bell, Q ≈ ${q.toFixed(1)}, covering ${range}): ${owns(ownerK)} it and ${roleOf(ownerK).plural ? 'are' : 'is'} buried by up to ${worst.toFixed(1)} dB there.`;
        }
        out.push({ text, sev: worst * (e - b + 1), side: cut[b].who });
        b = e;
      }
      if (!out.length) return [{ text: 'No clashes worth cutting right now: each part has its own space in this section.' }];
      return out.sort((x, y) => y.sev - x.sev).slice(0, 4);
    }

    // ---- drawing
    const x0f = (dpr) => 34 * dpr;
    const X = (f, x0, x1) => x0 + (x1 - x0) * Math.log(f / 25) / Math.log(20000 / 25);
    const colA = () => COLORS.teal, colB = () => COLORS.warn, colBad = () => COLORS.bad;
    function axes(g, w, dpr, yb) {
      const x0 = x0f(dpr), x1 = w - 8 * dpr;
      g.font = `${10 * dpr}px ${css('--mono')}`; g.fillStyle = COLORS.faint; g.textAlign = 'center'; g.textBaseline = 'top';
      [[50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k']].forEach(([f, t]) => {
        const x = X(f, x0, x1); g.strokeStyle = COLORS.line; g.beginPath(); g.moveTo(x, 6 * dpr); g.lineTo(x, yb); g.stroke(); g.fillText(t, x, yb + 3 * dpr);
      });
      return [x0, x1];
    }
    function drawSpec() {
      const d = fitCanvas(cSpec), g = cSpec.getContext('2d'), { w, h: H, dpr } = d;
      g.clearRect(0, 0, w, H);
      const yb = H - 16 * dpr, [x0, x1] = axes(g, w, dpr, yb);
      let top = -30;
      for (let b = 0; b < NB; b++) top = Math.max(top, db(fastA[b]), db(fastB[b]));
      top = Math.ceil(top / 6) * 6 + 3; const bot = top - 60;
      const Y = (v) => 6 * dpr + (yb - 6 * dpr) * (top - Math.max(bot, Math.min(top, v))) / (top - bot);
      // clash shading (fast values, so it moves with the music)
      const { v: cl } = clash(fastA, fastB);
      for (let b = 0; b < NB; b++) {
        const l = cl[b]; if (l < 3) continue;
        g.fillStyle = colBad(); g.globalAlpha = Math.min(0.35, 0.06 + l / 40);
        const xa = X(BANDS[b] / EDGE, x0, x1), xb = X(BANDS[b] * EDGE, x0, x1); g.fillRect(xa, 6 * dpr, xb - xa, yb - 6 * dpr);
      }
      g.globalAlpha = 1;
      g.font = `${10 * dpr}px ${css('--mono')}`; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillStyle = COLORS.faint;
      for (let v = Math.ceil(bot / 12) * 12; v <= top; v += 12) { g.strokeStyle = COLORS.line; g.beginPath(); g.moveTo(x0, Y(v)); g.lineTo(x1, Y(v)); g.stroke(); g.fillText(String(v), x0 - 4 * dpr, Y(v)); }
      [[fastA, colA()], [fastB, colB()]].forEach(([P, c]) => {
        g.strokeStyle = c; g.lineWidth = 2 * dpr; g.beginPath();
        for (let b = 0; b < NB; b++) { const x = X(BANDS[b], x0, x1), y = Y(db(P[b])); b ? g.lineTo(x, y) : g.moveTo(x, y); }
        g.stroke();
      });
      g.lineWidth = 1;
      g.textAlign = 'left'; g.textBaseline = 'top'; g.font = `${11 * dpr}px ${css('--font')}`;
      g.fillStyle = colA(); g.fillText(`A · ${roleName('A')}`, x0 + 6 * dpr, 8 * dpr);
      g.fillStyle = colB(); g.fillText(`B · ${roleName('B')}`, x0 + 6 * dpr, 22 * dpr);
    }
    let meterGeo = null;
    function drawMeter() {
      const d = fitCanvas(cMeter), g = cMeter.getContext('2d'), { w, h: H, dpr } = d;
      g.clearRect(0, 0, w, H);
      const yb = H - 30 * dpr, [x0, x1] = axes(g, w, dpr, yb);
      meterGeo = { x0, x1, dpr };
      const { v, own } = clash(slowA, slowB);
      const Y = (x) => yb - (yb - 8 * dpr) * Math.min(CAP, x) / CAP;
      g.font = `${10 * dpr}px ${css('--mono')}`; g.textAlign = 'right'; g.textBaseline = 'middle'; g.fillStyle = COLORS.faint;
      [3, 6, 9, 12].forEach((x) => { g.strokeStyle = COLORS.line; g.beginPath(); g.moveTo(x0, Y(x)); g.lineTo(x1, Y(x)); g.stroke(); g.fillText(String(x), x0 - 4 * dpr, Y(x)); });
      for (let b = 0; b < NB; b++) {
        const xa = X(BANDS[b] / EDGE, x0, x1) + 1, xb = X(BANDS[b] * EDGE, x0, x1) - 1;
        // bar: how buried this band's owner is; colour = whose space it is (red = shared)
        const o = own[b], c = o === 'A' ? colA() : o === 'B' ? colB() : colBad();
        g.fillStyle = c; g.globalAlpha = v[b] >= 3 ? 0.95 : 0.35;
        g.fillRect(xa, Y(v[b]), xb - xa, yb - Y(v[b]));
        // owner strip under the bars (outlined when you've overridden it)
        g.globalAlpha = o === 'shared' ? 0.35 : 0.8;
        g.fillStyle = o === 'shared' ? COLORS.faint : c;
        g.fillRect(xa, yb + 16 * dpr, xb - xa, 6 * dpr);
        g.globalAlpha = 1;
        if (state.override[b]) { g.strokeStyle = COLORS.text; g.strokeRect(xa, yb + 16 * dpr, xb - xa, 6 * dpr); }
      }
    }
    function drawHeat() {
      const d = fitCanvas(cHeat), g = cHeat.getContext('2d'), { w, h: H, dpr } = d;
      g.clearRect(0, 0, w, H);
      const cols = HEAT_SECONDS * 10, cw = w / cols, rh = H / NB;
      const bad = colBad();
      for (let i = 0; i < heat.length; i++) {
        const v = heat[i], x = w - (heat.length - i) * cw;
        for (let b = 0; b < NB; b++) {
          if (v[b] < 3) continue;
          g.fillStyle = bad; g.globalAlpha = Math.min(1, (v[b] - 2) / 10);
          g.fillRect(x, H - (b + 1) * rh, Math.ceil(cw), Math.ceil(rh));
        }
      }
      g.globalAlpha = 1; g.fillStyle = COLORS.faint; g.font = `${10 * dpr}px ${css('--mono')}`; g.textAlign = 'left'; g.textBaseline = 'middle';
      [100, 1000, 10000].forEach((f) => { const b = BANDS.findIndex((x) => x >= f); g.fillText(fmtHz(f), 4 * dpr, H - (b + 0.5) * rh); });
    }
    function drawSugg() {
      sugg.innerHTML = '';
      suggestions().forEach((s) => sugg.append(h('li', { class: s.side ? 'side-' + s.side : '', text: s.text })));
    }
    function drawStatus() {
      status.innerHTML = '';
      if (!sc.connected) {
        status.append(
          h('p', { class: 'hint', html: '<b>No sidechain yet.</b> Put MixHog on one bus (A, e.g. the bass bus), then send the other bus (B, e.g. guitars) into its sidechain:' }),
          h('ul', { class: 'hint ov-guide' },
            h('li', { html: '<b>Studio One:</b> click the <i>Side-Chain</i> button at the top of the plug-in window and tick the guitar bus (or add a send on the guitar bus and pick <i>MixHog</i> as its destination).' }),
            h('li', { html: '<b>Reaper:</b> on the guitar bus add a send to the bass bus, audio to channels 3/4; on the bass bus set its track channels to 4; in the plug-in\'s pin connector, inputs 3/4 are the sidechain.' }),
            h('li', { text: 'Other DAWs: look for "sidechain" in the plug-in header or the send destination list.' })));
      } else if (sc.level < 1e-4) {
        status.append(h('p', { class: 'hint', html: '<b>Sidechain connected, but silent.</b> Play the song: the bus you sent should be coming in.' }));
      } else {
        status.append(h('p', { class: 'hint ok', text: 'Sidechain connected and receiving audio. A passes through untouched; B is only measured.' }));
      }
    }
    function drawAll() { drawStatus(); drawSpec(); drawMeter(); drawHeat(); drawSugg(); }

    // click a band in the meter: owner auto → A → B → shared → auto
    cMeter.addEventListener('click', (e) => {
      if (!meterGeo) return;
      const r = cMeter.getBoundingClientRect(), x = (e.clientX - r.left) * meterGeo.dpr;
      const f = 25 * Math.pow(20000 / 25, (x - meterGeo.x0) / (meterGeo.x1 - meterGeo.x0));
      const b = BANDS.findIndex((c) => f >= c / EDGE && f < c * EDGE);
      if (b < 0) return;
      const order = [undefined, 'A', 'B', 'shared'];
      const next = order[(order.indexOf(state.override[b]) + 1) % order.length];
      if (next) state.override[b] = next; else delete state.override[b];
      save();
      if (toast) toast(`${fmtF(BANDS[b])}: ${next ? (next === 'shared' ? 'shared' : 'owned by ' + next + ' (' + roleName(next) + ')') : 'back to automatic (' + owner(b) + ')'}`);
      drawMeter(); drawSugg();
    });

    let slowDraw = 0;
    return {
      status(s) {
        const key = (x) => (x.connected ? (x.level > 1e-4 ? 'on' : 'silent') : 'off');
        const was = key(sc);
        sc = s || { connected: false, level: 0 };
        if (key(sc) !== was || !status.childElementCount) drawStatus();
      },
      update(A, B, binHz, dt, playing) {
        const pa = new Float64Array(NB), pb = new Float64Array(NB);
        bandPowers(A, binHz, pa); bandPowers(B, binHz, pb);
        const kf = 1 - Math.exp(-dt / 0.25), ks = 1 - Math.exp(-dt / 4);
        const live = playing && sc.level > 1e-4;
        for (let b = 0; b < NB; b++) {
          fastA[b] += kf * (pa[b] - fastA[b]); fastB[b] += kf * (pb[b] - fastB[b]);
          if (live) { slowA[b] += ks * (pa[b] - slowA[b]); slowB[b] += ks * (pb[b] - slowB[b]); }
        }
        if (live) seen += dt;
        // heatmap: one column per 100 ms (the worse of the two losses)
        heatAcc += dt;
        if (live) {
          const { v } = clash(pa, pb);
          for (let b = 0; b < NB; b++) heatCol[b] = Math.max(heatCol[b], v[b]);
          heatN++;
        }
        if (heatAcc >= 0.1) {
          heatAcc = 0;
          if (heatN) { heat.push(heatCol); heatCol = new Float32Array(NB); heatN = 0; if (heat.length > HEAT_SECONDS * 10) heat.shift(); }
          drawHeat();
        }
        drawSpec();
        slowDraw += dt;
        if (slowDraw >= 0.5) { slowDraw = 0; drawMeter(); drawSugg(); }
      },
      redraw: drawAll,
      // for tests
      _model: { BANDS, overlap, clash, owner, suggestions, weight, state, feed: (pa, pb) => { slowA.set(pa); slowB.set(pb); seen = 10; } },
    };
  };
})();
