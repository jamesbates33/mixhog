/* Shared band definitions, target curve and DSP helpers.
   Loaded by the page (window) and by the analysis worker (importScripts). */
(function (root) {
  'use strict';

  // ISO 1/3-octave centre frequencies, 25 Hz – 20 kHz (30 bands)
  const BANDS = [25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
    1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000];

  const EDGE = Math.pow(2, 1 / 6);
  const bandEdges = (fc) => [fc / EDGE, fc * EDGE];

  // Approximate long-term 1/3-octave balance of modern alternative-rock masters,
  // in dB relative to each other (absolute level is aligned at runtime).
  // Derived from typical guitar-band LTAS: solid 60–125 Hz kick/bass body, sub
  // rolling off below ~40 Hz, gentle downward tilt through the mids, steeper above 6 kHz.
  // Use a reference track as the target when you want something exact.
  const ALT_ROCK_TARGET = [
    -9.0, -5.5, -2.5, 0.0, 1.5, 2.0, 2.0, 1.5, 1.0, 0.5, 0.0, -0.3, -0.6, -0.8, -1.0, -1.2,
    -1.4, -1.7, -2.0, -2.4, -2.8, -3.3, -4.0, -4.8, -5.8, -7.0, -8.5, -10.5, -14.0, -20.0];

  // Genre targets: estimated long-term balances, written as differences from the alt-rock curve
  // at anchor frequencies (interpolated in log frequency). lufs = typical master range
  // (integrated). Approximate by nature: use a reference track as the target for anything exact.
  const G_ANCHORS = [25, 40, 63, 100, 200, 400, 800, 1600, 3150, 6300, 10000, 16000, 20000];
  // Broad styles only; sub-genres that share a balance share one curve ("House / techno").
  // Groups appear in this order in the target menus (GENRE_GROUPS).
  const GENRE_DEFS = [
    // id, name, group, lufs [lo, hi], deltas at G_ANCHORS
    ['altrock',   'Alt / indie rock',  'Rock',  [-11, -7], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
    // Desert rock: measured from 58 QOTSA album tracks (self-titled to Era Vulgaris, lossless CD rips,
    // album averages, 2026-11-27): very little sub, fuzz bump 200-800 Hz, darker from 3 kHz up
    ['desert',    'Desert rock',       'Rock',  [-10, -6], [-15, -11, -3, -0.5, 1, 1.5, 1.5, 0, -2, -4.5, -5, -9.5, -10]],
    ['classic',   'Classic rock / blues', 'Rock', [-14, -9], [-4, -2.5, -1, 0, 0.5, 1, 1, 0.5, 0, -1, -2, -3.5, -4]],
    ['hardrock',  'Hard rock',         'Rock',  [-11, -8], [-2, -1, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0, -0.5, -1, -1]],
    ['grunge',    'Grunge',            'Rock',  [-12, -8], [-3, -1.5, -0.5, 0, 0.5, 1, 1, 0.5, 0, -0.5, -1.5, -2.5, -3]],
    ['punk',      'Punk',              'Rock',  [-11, -7], [-3, -2, -1, -0.5, 0, 0.5, 1, 1, 0.5, 0, -0.5, -1.5, -2]],
    ['poppunk',   'Pop-punk / emo',    'Rock',  [-10, -7], [-1, 0, 0.5, 0.5, -0.5, -1, -0.5, 0, 0.5, 1, 1, 0.5, 0]],
    ['industrial','Industrial',        'Rock',  [-10, -7], [2, 2, 1, 0.5, -0.5, -1, -1, -0.5, 0.5, 0.5, 0.5, 0, 0]],
    ['heavymetal','Heavy metal',       'Metal', [-12, -8], [-4, -2.5, -1, -0.5, 0, 0.5, 1, 1, 0.5, 0, -1, -2, -3]],
    ['thrash',    'Thrash metal',      'Metal', [-11, -7], [-3, -1.5, -0.5, 0, -0.5, -1.5, -1.5, -0.5, 0.5, 0.5, 0, -1, -2]],
    ['death',     'Death metal',       'Metal', [-10, -6], [0, 0.5, 0.5, 0.5, -0.5, -1.5, -1.5, -0.5, 0.5, 1, 0.5, 0, -0.5]],
    // black metal: thin low end, harsh and bright upper mids (tremolo guitars, blast-beat cymbals)
    ['black',     'Black metal',       'Metal', [-12, -8], [-6, -4, -2, -1, -1, -1, 0, 1, 1.5, 1.5, 1, 0, -1]],
    // doom / sludge / stoner metal: heavy low mids and lows, dark top
    ['doom',      'Doom / sludge',     'Metal', [-11, -7], [-2, 0, 1, 1, 1.5, 1.5, 0.5, -0.5, -1.5, -2.5, -3, -4, -4]],
    ['numetal',   'Nu-metal',          'Metal', [-10, -7], [1.5, 2, 1.5, 1, -0.5, -1.5, -1.5, -0.5, 0.5, 0.5, 0.5, 0, 0]],
    ['metalcore', 'Metalcore',         'Metal', [-9, -6],  [1, 1, 0.5, 0.5, -0.5, -1, -1, -0.5, 0.5, 1, 1, 1, 0.5]],
    ['progmetal', 'Progressive metal', 'Metal', [-11, -8], [1, 1, 0.5, 0, -0.5, -0.5, -0.5, 0, 0.5, 1, 1, 0.5, 0]],
    ['pop',       'Pop',               'Pop & urban', [-10, -7], [2, 2.5, 1.5, 0.5, -1, -1.5, -1.5, -1, 0, 1, 2, 2.5, 2]],
    ['hiphop',    'Hip-hop / trap',    'Pop & urban', [-10, -6], [6, 5.5, 3.5, 1.5, -1, -2, -2, -1.5, -1, -0.5, 0, 0, 0]],
    // R&B / soul: warm sub, no guitar-heavy mids, smooth but open top
    ['rnb',       'R&B / soul',        'Pop & urban', [-11, -8], [4, 3.5, 2, 1, -0.5, -1, -1, -0.5, 0, 0.5, 1, 1.5, 1]],
    // reggae / dub: bass-led 60-100 Hz, softer sub than trap, darker highs
    ['reggae',    'Reggae / dub',      'Pop & urban', [-12, -8], [2, 3, 3, 2, 0, -1, -1.5, -1.5, -1.5, -2, -2.5, -3, -3]],
    // house / techno: four-on-the-floor kick at 50-63 Hz, clean low mids, crisp hats
    ['house',     'House / techno',    'Electronic', [-9, -6], [3, 4, 3, 1, -1, -1.5, -1.5, -1, 0, 1, 1.5, 1.5, 1]],
    // EDM / trance: as house, brighter and louder (supersaws, big top end)
    ['edm',       'EDM / trance',      'Electronic', [-8, -5], [3, 3.5, 2.5, 1, -1, -1.5, -1, -0.5, 0.5, 1.5, 2.5, 3, 2.5]],
    // drum & bass / dubstep: the most sub, bright drums, very loud
    ['dnb',       'Drum & bass / dubstep', 'Electronic', [-8, -4], [5, 5.5, 3.5, 1, -1, -1.5, -1, -0.5, 0.5, 1.5, 2, 2, 1.5]],
    // ambient / chill / lo-fi: gentle, quieter, softer and rolled-off top
    ['ambient',   'Ambient / chill',   'Electronic', [-16, -11], [0, 0.5, 0.5, 0.5, 0.5, 0.5, 0, -0.5, -1, -1.5, -2, -3, -4]],
    ['folk',      'Folk / acoustic',   'Acoustic', [-16, -11], [-6, -4, -2, -1, 0.5, 1, 1, 0.5, 0, 0, 0, -0.5, -1]],
    // country: moderate low end, forward vocal and acoustic presence
    ['country',   'Country',           'Acoustic', [-11, -8], [-3, -2, -0.5, 0, 0, 0, 0, 0.5, 1, 1, 1, 0.5, 0]],
    // jazz: upright bass instead of sub, warm mids, natural cymbals, light compression
    ['jazz',      'Jazz',              'Acoustic', [-18, -12], [-6, -3.5, -1, 0, 1, 1.5, 1, 0, -0.5, -0.5, -0.5, -1, -2]],
    // orchestral / classical: little sub, full lower mids, softer top, very dynamic
    ['classical', 'Orchestral / classical', 'Acoustic', [-23, -14], [-5, -3, -1, 0, 1, 1.5, 1, -0.5, -1.5, -2.5, -3.5, -4.5, -5]],
  ];
  function genreDelta(d, f) {
    const A = G_ANCHORS, lf = Math.log(f);
    if (f <= A[0]) return d[0];
    for (let i = 1; i < A.length; i++) if (f <= A[i]) {
      const t = (lf - Math.log(A[i - 1])) / (Math.log(A[i]) - Math.log(A[i - 1]));
      return d[i - 1] + t * (d[i] - d[i - 1]);
    }
    return d[d.length - 1];
  }
  const GENRES = GENRE_DEFS.map(([id, name, group, lufs, d]) => ({
    id, name, group, lufs,
    db: BANDS.map((f, i) => Math.round((ALT_ROCK_TARGET[i] + genreDelta(d, f)) * 100) / 100),
  }));
  const GENRE_GROUPS = [...new Set(GENRES.map((g) => g.group))]; // menu order
  const isGenre = (id) => GENRES.some((g) => g.id === id);
  const genre = (id) => GENRES.find((g) => g.id === id) || GENRES[0];

  // Tolerance (± dB) before something is flagged. Extremes vary more between masters.
  const TOLERANCE = BANDS.map((f) => (f < 40 ? 4.5 : f < 80 ? 3.5 : f > 10000 ? 4.5 : 3.0));
  // A genre as a target curve for makeReport/makeLive ({db, tol, label, name, lufs})
  const genreTarget = (id) => { const g = genre(id); return { db: g.db, tol: TOLERANCE, label: g.name, name: g.name, lufs: g.lufs, genre: g.id }; };

  // Problem zones for alt rock, used by findings and resonance labels.
  const ZONES = [
    { id: 'sub',      lo: 20,    hi: 56,    name: 'Sub',        tip: 'Felt more than heard. Too much eats headroom and makes the master pump; check the kick/bass sub tails and high-pass guitars & vocals.' },
    { id: 'bass',     lo: 56,    hi: 140,   name: 'Bass',       tip: 'Kick and bass guitar body. Build-up here sounds boomy; carve space so kick and bass are not on the same note frequency.' },
    { id: 'lowmid', plural: true,   lo: 140,   hi: 450,   name: 'Low mids',   tip: 'Classic mud zone for rock: stacked rhythm guitars, bass harmonics, room mics. A few dB cut on guitars around 200–400 Hz usually clears it.' },
    { id: 'mid', plural: true,      lo: 450,   hi: 1800,  name: 'Mids',       tip: 'Boxy/honky around 500–1 kHz. Snare body, guitar and vocal core live here.' },
    { id: 'uppermid', plural: true, lo: 1800,  hi: 5500,  name: 'Upper mids', tip: 'Presence and bite, but also harshness/ear fatigue from distorted guitars and cymbals. Vocals need room here.' },
    { id: 'presence', lo: 5500,  hi: 9500,  name: 'Presence',   tip: 'Sibilance (vocals) and cymbal fizz. De-ess vocals; tame guitar fizz with a low-pass around 8–10 kHz.' },
    { id: 'air',      lo: 9500,  hi: 22000, name: 'Air',        tip: 'Sheen and openness. Too little sounds dull, too much sounds brittle.' },
  ];
  const zoneFor = (f) => ZONES.find((z) => f >= z.lo && f < z.hi) || ZONES[ZONES.length - 1];

  // Listening solo bands: exactly the zones the low-end dials and the report use, so what you
  // solo is what a finding talks about (site Solo buttons and the plugin's Solo band)
  const SOLO_BANDS = ZONES.map((z) => ({ id: z.id, label: z.name, lo: z.lo, hi: Math.min(z.hi, 20000) }));
  // Several solo bands at once: neighbouring bands merge into one range (so one band, or a run of
  // them, is a single HP/LP pair); separate runs play side by side. At most SOLO_RUNS runs (7 bands
  // can only make 4). Returns [{lo, hi}] low to high.
  const SOLO_RUNS = 4;
  function soloRuns(ids) {
    const set = new Set(ids || []);
    const runs = [];
    SOLO_BANDS.forEach((b) => {
      if (!set.has(b.id)) return;
      const last = runs[runs.length - 1];
      if (last && last.hi === b.lo) last.hi = b.hi; else runs.push({ lo: b.lo, hi: b.hi });
    });
    return runs.slice(0, SOLO_RUNS);
  }

  // Streaming platform loudness normalisation targets (integrated LUFS)
  const PLATFORMS = [
    { name: 'Spotify', lufs: -14 },
    { name: 'YouTube', lufs: -14 },
    { name: 'Amazon', lufs: -14 },
    { name: 'Apple Music', lufs: -16 },
  ];

  // ITU-R BS.1770 K-weighting biquad coefficients for any sample rate
  // (same derivation as libebur128). Returns two stages: {b:[..], a:[1,a1,a2]}.
  function kWeighting(fs) {
    let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    let K = Math.tan(Math.PI * f0 / fs);
    const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / Q + K * K;
    const shelf = {
      b: [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0],
      a: [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0],
    };
    f0 = 38.13547087602444; Q = 0.5003270373238773;
    K = Math.tan(Math.PI * f0 / fs);
    a0 = 1 + K / Q + K * K;
    const hp = { b: [1, -2, 1], a: [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0] };
    return [shelf, hp];
  }

  const lufsFromPower = (p) => (p > 0 ? -0.691 + 10 * Math.log10(p) : -Infinity);

  // BS.1770 gated integrated loudness from an array of 400 ms block powers (sum over channels)
  function gatedLoudness(blockPowers) {
    const absGate = Math.pow(10, (-70 + 0.691) / 10);
    let sum = 0, n = 0;
    for (const p of blockPowers) if (p > absGate) { sum += p; n++; }
    if (!n) return -Infinity;
    const relGate = (sum / n) * Math.pow(10, -10 / 10);
    let s2 = 0, n2 = 0;
    for (const p of blockPowers) if (p > absGate && p > relGate) { s2 += p; n2++; }
    return n2 ? lufsFromPower(s2 / n2) : -Infinity;
  }

  // EBU Tech 3342 loudness range from short-term (3 s) block powers
  function loudnessRange(stPowers) {
    const absGate = Math.pow(10, (-70 + 0.691) / 10);
    const gated = stPowers.filter((p) => p > absGate);
    if (gated.length < 2) return 0;
    const mean = gated.reduce((a, b) => a + b, 0) / gated.length;
    const rel = mean * Math.pow(10, -20 / 10);
    const vals = gated.filter((p) => p > rel).map(lufsFromPower).sort((a, b) => a - b);
    if (vals.length < 2) return 0;
    const pct = (q) => vals[Math.min(vals.length - 1, Math.max(0, Math.round(q * (vals.length - 1))))];
    return pct(0.95) - pct(0.10);
  }

  const db = (p) => (p > 1e-20 ? 10 * Math.log10(p) : -200);

  // ---- Shared spectrum grid (live analyser, offline analysis and every chart use this).
  // Fine points every 1/24 octave at 1000·2^(k/24) Hz, 24.8 Hz – 19.6 kHz (232 points).
  // Coarser detail levels group these, so all views agree with each other.
  const FINE_K0 = -128, FINE_K1 = 103;
  const FINE_F = [];
  for (let k = FINE_K0; k <= FINE_K1; k++) FINE_F.push(1000 * Math.pow(2, k / 24));
  const DETAILS = [3, 6, 12, 24]; // display points per octave
  const THIRD_BW = Math.pow(2, 1 / 6) - Math.pow(2, -1 / 6); // 1/3-octave bandwidth as a fraction of its centre

  // Power density (per Hz) at each fine point, from one-sided FFT bin powers P[bin].
  // Bins inside the point's ±1/48-octave window are averaged; where the window is narrower
  // than one bin (low end) the density is interpolated between neighbouring bins.
  function fineDensity(P, binHz, nBins) {
    const out = new Float64Array(FINE_F.length), e = Math.pow(2, 1 / 48);
    for (let i = 0; i < FINE_F.length; i++) {
      const f = FINE_F[i];
      let b0 = Math.ceil(f / e / binHz), b1 = Math.floor(f * e / binHz);
      b0 = Math.max(1, b0); b1 = Math.min(nBins - 1, b1);
      let v;
      if (b1 >= b0) { v = 0; for (let b = b0; b <= b1; b++) v += P[b]; v /= (b1 - b0 + 1); }
      else {
        const x = f / binHz, k = Math.min(nBins - 2, Math.max(1, Math.floor(x))), t = Math.min(1, Math.max(0, x - k));
        v = P[k] * (1 - t) + P[k + 1] * t;
      }
      out[i] = v / binHz;
    }
    return out;
  }

  // Group fine densities into display bands (res = points per octave).
  // Levels are dB per 1/3 octave at every resolution, so curves sit at the same height
  // whatever the detail (and match the 1/3-octave band levels used by the findings).
  function displayBands(dens, res) {
    const g = 24 / res, f = [], v = [];
    for (let i = 0; i < FINE_F.length; i++) {
      if ((FINE_K0 + i) % g !== 0) continue;
      let s = 0, w = 0;
      const half = g / 2;
      for (let j = -Math.floor(half); j <= Math.floor(half); j++) {
        const q = i + j;
        if (q < 0 || q >= FINE_F.length) continue;
        const wt = g > 1 && Math.abs(j) === half ? 0.5 : 1;
        s += dens[q] * wt; w += wt;
      }
      f.push(FINE_F[i]);
      v.push(db((s / w) * FINE_F[i] * THIRD_BW));
    }
    return { f, v };
  }

  // Log-frequency linear interpolation of a curve (fs ascending), clamped at the ends.
  function interpLog(fs, vs, f) {
    if (f <= fs[0]) return vs[0];
    if (f >= fs[fs.length - 1]) return vs[vs.length - 1];
    let i = 1;
    while (fs[i] < f) i++;
    const t = Math.log(f / fs[i - 1]) / Math.log(fs[i] / fs[i - 1]);
    return vs[i - 1] + (vs[i] - vs[i - 1]) * t;
  }

  root.JAMBI = {
    BANDS, bandEdges, ALT_ROCK_TARGET, GENRES, GENRE_GROUPS, isGenre, genre, genreTarget, TOLERANCE, ZONES, zoneFor, SOLO_BANDS, SOLO_RUNS, soloRuns, PLATFORMS,
    kWeighting, lufsFromPower, gatedLoudness, loudnessRange, db,
    FINE_F, DETAILS, fineDensity, displayBands, interpLog,
  };
})(typeof self !== 'undefined' ? self : this);
