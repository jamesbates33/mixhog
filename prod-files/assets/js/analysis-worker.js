/* Whole-track offline analysis. Runs in a Web Worker so the page stays responsive.
   Input:  { id, sampleRate, channels: [Float32Array L, Float32Array R] }
   Output: { id, result } (see bottom), plus { id, progress } messages. */
'use strict';
importScripts('bands.js' + self.location.search); // same ?v= as the worker, so caches stay in step
const J = self.JAMBI;

// ------------------------------------------------------------------ FFT (radix-2, in place)
function makeFFT(n) {
  const levels = Math.log2(n) | 0;
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let x = i, r = 0;
    for (let b = 0; b < levels; b++) { r = (r << 1) | (x & 1); x >>>= 1; }
    rev[i] = r;
  }
  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >>> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tre = re[l] * cos[k] + im[l] * sin[k];
          const tim = -re[l] * sin[k] + im[l] * cos[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  };
}

// ------------------------------------------------------------------ helpers
function biquadInPlace(x, c) {
  const [b0, b1, b2] = c.b, a1 = c.a[1], a2 = c.a[2];
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const y = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = xi; y2 = y1; y1 = y;
    x[i] = y;
  }
}

// 4x oversampling polyphase FIR for true-peak (64 taps, Kaiser window)
function truePeakFilter() {
  const P = 4, N = 64, c = N / 2, h = new Float64Array(N); // integer centre: phases land on exact quarter-samples
  const bessel0 = (x) => { let s = 1, t = 1; for (let k = 1; k < 25; k++) { t *= (x / (2 * k)) * (x / (2 * k)); s += t; } return s; };
  const beta = 7, i0b = bessel0(beta);
  for (let j = 0; j < N; j++) {
    const t = (j - c) / P;
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    const r = (j - c) / c;
    h[j] = sinc * bessel0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / i0b;
  }
  // phases[p][k] = h[p + 4k]
  const phases = [];
  for (let p = 0; p < P; p++) {
    const ph = new Float64Array(N / P);
    for (let k = 0; k < N / P; k++) ph[k] = h[p + P * k];
    // normalise each phase to unity DC gain
    const s = ph.reduce((a, b) => a + b, 0);
    for (let k = 0; k < ph.length; k++) ph[k] /= s;
    phases.push(ph);
  }
  return phases;
}

function truePeak(x, samplePeak, phases) {
  const taps = phases[0].length;
  const thr = samplePeak * 0.5, kc = taps >> 1;
  let tp = samplePeak;
  for (let i = taps; i < x.length; i++) {
    const a = x[i - kc + 1], b = x[i - kc];
    if ((a > thr || a < -thr) || (b > thr || b < -thr)) {
      for (let p = 0; p < phases.length; p++) {
        const ph = phases[p];
        let y = 0;
        for (let k = 0; k < taps; k++) y += x[i - k] * ph[k];
        if (y > tp) tp = y; else if (-y > tp) tp = -y;
      }
    }
  }
  return tp;
}

// ------------------------------------------------------------------ main analysis
function analyse(sampleRate, L, R, post) {
  const n = L.length;
  const out = { sampleRate, duration: n / sampleRate };

  // ---- peaks, clipping, DC, RMS, correlation
  let pkL = 0, pkR = 0, sumL = 0, sumR = 0, ssL = 0, ssR = 0, sLR = 0;
  let clipEvents = 0, overs = 0, runL = 0, runR = 0;
  const CLIP = 0.9995;
  for (let i = 0; i < n; i++) {
    const l = L[i], r = R[i];
    const al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
    if (al > pkL) pkL = al;
    if (ar > pkR) pkR = ar;
    sumL += l; sumR += r; ssL += l * l; ssR += r * r; sLR += l * r;
    if (al > 1) overs++;
    if (ar > 1) overs++;
    if (al >= CLIP) { runL++; if (runL === 3) clipEvents++; } else runL = 0;
    if (ar >= CLIP) { runR++; if (runR === 3) clipEvents++; } else runR = 0;
  }
  const samplePeak = Math.max(pkL, pkR);
  out.samplePeakDb = 20 * Math.log10(samplePeak || 1e-10);
  out.dcOffset = [sumL / n, sumR / n];
  out.rmsDb = 10 * Math.log10(((ssL + ssR) / (2 * n)) || 1e-20);
  out.crestDb = out.samplePeakDb - out.rmsDb;
  out.correlation = ssL > 0 && ssR > 0 ? sLR / Math.sqrt(ssL * ssR) : 1;
  out.clipEvents = clipEvents;
  out.overs = overs;
  post(0.08);

  // ---- true peak (4x oversampled)
  const phases = truePeakFilter();
  const tpL = truePeak(L, pkL, phases);
  post(0.16);
  const tpR = truePeak(R, pkR, phases);
  out.truePeakDb = 20 * Math.log10(Math.max(tpL, tpR) || 1e-10);
  post(0.24);

  // ---- loudness (BS.1770-4 / EBU R128) via 100 ms segments
  const k = J.kWeighting(sampleRate);
  const seg = Math.round(sampleRate * 0.1);
  const nSeg = Math.floor(n / seg);
  const segPow = new Float64Array(nSeg);
  for (const ch of [L, R]) {
    const y = new Float32Array(ch);
    biquadInPlace(y, k[0]);
    biquadInPlace(y, k[1]);
    for (let s = 0; s < nSeg; s++) {
      let acc = 0;
      const o = s * seg;
      for (let i = 0; i < seg; i++) { const v = y[o + i]; acc += v * v; }
      segPow[s] += acc / seg;
    }
  }
  const windowPowers = (len) => {
    const res = [];
    let acc = 0;
    for (let s = 0; s < nSeg; s++) {
      acc += segPow[s];
      if (s >= len) acc -= segPow[s - len];
      if (s >= len - 1) res.push(acc / len);
    }
    return res;
  };
  const momentary = windowPowers(4);   // 400 ms blocks, 100 ms hop (75% overlap)
  const shortTerm = windowPowers(30);  // 3 s blocks, 100 ms hop
  out.integratedLufs = J.gatedLoudness(momentary);
  out.lra = J.loudnessRange(shortTerm);
  out.maxMomentary = momentary.length ? Math.max(...momentary.map(J.lufsFromPower)) : -Infinity;
  out.maxShortTerm = shortTerm.length ? Math.max(...shortTerm.map(J.lufsFromPower)) : -Infinity;
  out.plr = out.truePeakDb - out.integratedLufs;
  // short-term loudness curve, one point per 0.5 s (padded so index*0.5 s = time)
  const stCurve = [];
  for (let s = 0; s < nSeg; s += 5) {
    const idx = s - 29;
    stCurve.push(idx >= 0 ? J.lufsFromPower(shortTerm[idx]) : (s >= 3 ? J.lufsFromPower(momentary[s - 3]) : -70));
  }
  out.shortTermCurve = stCurve.map((v) => (isFinite(v) ? Math.round(v * 10) / 10 : -70));
  post(0.36);

  // ---- spectrum: long-term mid/side average + spectrogram
  const N = 8192, hop = 4096, half = N / 2;
  const fft = makeFFT(N);
  const win = new Float64Array(N);
  let winPow = 0;
  for (let i = 0; i < N; i++) { win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); winPow += win[i] * win[i]; }
  const re = new Float64Array(N), im = new Float64Array(N);
  const midP = new Float64Array(half + 1), sideP = new Float64Array(half + 1);
  const binHz = sampleRate / N;

  // spectrogram rows: 1/6-octave from 20 Hz to 20 kHz
  const rowsF = [];
  for (let f = 20; f <= Math.min(20000, sampleRate / 2 * 0.98); f *= Math.pow(2, 1 / 6)) rowsF.push(f);
  const rowBins = rowsF.map((f) => {
    const lo = Math.max(1, Math.floor(f / Math.pow(2, 1 / 12) / binHz));
    const hi = Math.max(lo + 1, Math.ceil(f * Math.pow(2, 1 / 12) / binHz));
    return [lo, Math.min(hi, half)];
  });
  const nFrames = Math.max(1, Math.floor((n - N) / hop) + 1);
  const cols = Math.min(900, nFrames);
  const spec = new Float64Array(cols * rowsF.length);
  const colCount = new Uint32Array(cols);
  const framePow = new Float64Array(half + 1);

  for (let fi = 0; fi < nFrames; fi++) {
    const o = fi * hop;
    for (let i = 0; i < N; i++) {
      const l = o + i < n ? L[o + i] : 0, r = o + i < n ? R[o + i] : 0;
      re[i] = 0.5 * (l + r) * win[i];
      im[i] = 0.5 * (l - r) * win[i];
    }
    fft(re, im);
    // split the packed transform: M[k] = (X[k] + X*[N-k]) / 2, S[k] = (X[k] - X*[N-k]) / 2j
    for (let b = 0; b <= half; b++) {
      const nb = (N - b) % N;
      const xr = re[b], xi = im[b], yr = re[nb], yi = -im[nb];
      const mr = 0.5 * (xr + yr), mi = 0.5 * (xi + yi);
      const sr = 0.5 * (xi - yi), si = -0.5 * (xr - yr);
      const pm = mr * mr + mi * mi, ps = sr * sr + si * si;
      midP[b] += pm; sideP[b] += ps;
      framePow[b] = pm + ps;
    }
    const c = Math.min(cols - 1, Math.floor(fi * cols / nFrames));
    colCount[c]++;
    for (let r = 0; r < rowBins.length; r++) {
      let acc = 0;
      for (let b = rowBins[r][0]; b < rowBins[r][1]; b++) acc += framePow[b];
      spec[c * rowsF.length + r] += acc;
    }
    if ((fi & 63) === 0) post(0.36 + 0.56 * fi / nFrames);
  }

  // normalise (Parseval): summed one-sided bin power = mean-square signal power,
  // so band levels read as dB RMS (a full-scale sine reads -3 dB)
  const normS = 2 / (N * winPow);
  const norm = normS / nFrames;
  for (let b = 0; b <= half; b++) { midP[b] *= norm; sideP[b] *= norm; }
  const specDb = new Float32Array(spec.length);
  for (let c = 0; c < cols; c++) {
    const cc = colCount[c] || 1;
    for (let r = 0; r < rowsF.length; r++) specDb[c * rowsF.length + r] = J.db(spec[c * rowsF.length + r] * normS / cc);
  }
  out.spectrogram = { cols, rows: rowsF.length, freqs: rowsF, data: specDb };

  // ---- 1/3-octave band levels (mid, side, total)
  const bandSum = (P, lo, hi) => {
    let b0 = Math.round(lo / binHz), b1 = Math.round(hi / binHz);
    b0 = Math.max(1, Math.min(half, b0)); b1 = Math.max(b0 + 1, Math.min(half + 1, b1));
    let acc = 0;
    for (let b = b0; b < b1; b++) acc += P[b];
    return acc;
  };
  out.bands = J.BANDS.map((fc) => {
    const [lo, hi] = J.bandEdges(fc);
    if (lo >= sampleRate / 2) return { fc, mid: -200, side: -200, total: -200 };
    const m = bandSum(midP, lo, hi), s = bandSum(sideP, lo, hi);
    return { fc, mid: J.db(m), side: J.db(s), total: J.db(m + s) };
  });

  // shared fine spectrum (1/24 octave densities, dB) for the charts at any detail level
  const r2 = (x) => Math.round(x * 100) / 100;
  out.fine = {
    mid: Array.from(J.fineDensity(midP, binHz, half + 1), (x) => r2(J.db(x))),
    side: Array.from(J.fineDensity(sideP, binHz, half + 1), (x) => r2(J.db(x))),
  };

  // low-end stereo width: side vs mid energy below 120 Hz
  const lowM = bandSum(midP, 20, 120), lowS = bandSum(sideP, 20, 120);
  out.lowSideDb = J.db(lowS) - J.db(lowM);
  out.sideDb = J.db(bandSum(sideP, 20, 20000)) - J.db(bandSum(midP, 20, 20000));

  // ---- resonance / build-up detection on a fine log-frequency curve
  const fine = [];
  for (let f = 30; f <= Math.min(16000, sampleRate / 2 * 0.9); f *= Math.pow(2, 1 / 24)) {
    const lo = f / Math.pow(2, 1 / 48), hi = f * Math.pow(2, 1 / 48);
    let b0 = Math.floor(lo / binHz), b1 = Math.ceil(hi / binHz);
    b0 = Math.max(1, b0); b1 = Math.max(b0 + 1, b1);
    let acc = 0;
    for (let b = b0; b < b1; b++) acc += midP[b] + sideP[b];
    fine.push({ f, db: J.db(acc / (b1 - b0)) });
  }
  const W = 12; // ±1/2 octave smoothing
  const smooth = fine.map((_, i) => {
    let acc = 0, cnt = 0;
    for (let j = Math.max(0, i - W); j <= Math.min(fine.length - 1, i + W); j++) { acc += fine[j].db; cnt++; }
    return acc / cnt;
  });
  let peaks = [];
  for (let i = 1; i < fine.length - 1; i++) {
    const ex = fine[i].db - smooth[i];
    if (ex >= 2.5 && fine[i].db >= fine[i - 1].db && fine[i].db >= fine[i + 1].db) {
      // width: how far either side stays above half the excess
      let a = i, b = i;
      while (a > 0 && fine[a - 1].db - smooth[a - 1] > ex / 2) a--;
      while (b < fine.length - 1 && fine[b + 1].db - smooth[b + 1] > ex / 2) b++;
      const octaves = (b - a + 1) / 24;
      peaks.push({ f: fine[i].f, excess: ex, q: 1 / Math.max(octaves, 1 / 24) });
    }
  }
  peaks.sort((p, q) => q.excess - p.excess);
  const kept = [];
  for (const p of peaks) {
    if (kept.every((k2) => Math.abs(Math.log2(p.f / k2.f)) > (p.f < 120 ? 1 / 3 : 1 / 6))) kept.push(p);
    if (kept.length >= 8) break;
  }
  out.resonances = kept.sort((a, b) => a.f - b.f).map((p) => ({
    f: Math.round(p.f), excess: Math.round(p.excess * 10) / 10, q: Math.round(p.q * 10) / 10, zone: J.zoneFor(p.f).id,
  }));
  out.fineCurve = fine.map((p, i) => [Math.round(p.f), Math.round(p.db * 10) / 10, Math.round(smooth[i] * 10) / 10]);
  post(1);
  return out;
}

// ------------------------------------------------------------------ stems: band energy over time
// Not used by the site any more (the Stems tab was removed). Kept for a future frequency-overlap
// feature in the MixHog plugin, which bundles this worker.
// 1/6-octave bands, 31.5 Hz – 16 kHz
const STEM_BANDS = (() => { const b = []; for (let i = 0; ; i++) { const f = 31.5 * Math.pow(2, i / 6); if (f > 16200) break; b.push(f); } return b; })();

function stemFrames(sampleRate, L, R, post) {
  const n = L.length, N = 8192, hop = 4096, half = N / 2;
  const fft = makeFFT(N);
  const win = new Float64Array(N);
  let winPow = 0;
  for (let i = 0; i < N; i++) { win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); winPow += win[i] * win[i]; }
  const norm = 2 / (N * winPow);
  const binHz = sampleRate / N;
  const ranges = STEM_BANDS.map((f) => {
    let a = Math.floor(f / Math.pow(2, 1 / 12) / binHz), b = Math.ceil(f * Math.pow(2, 1 / 12) / binHz);
    a = Math.max(1, Math.min(half - 1, a)); b = Math.max(a + 1, Math.min(half, b));
    return [a, b];
  });
  const nb = STEM_BANDS.length;
  const nFrames = Math.max(1, Math.floor((n - N) / hop) + 1);
  const frames = new Float32Array(nFrames * nb);
  const ltas = new Float64Array(nb);
  const re = new Float64Array(N), im = new Float64Array(N), pw = new Float64Array(half + 1);
  for (let fi = 0; fi < nFrames; fi++) {
    const o = fi * hop;
    for (let i = 0; i < N; i++) {
      const k = o + i;
      re[i] = (k < n ? L[k] : 0) * win[i];
      im[i] = (k < n ? R[k] : 0) * win[i];
    }
    fft(re, im);
    // unpack two real FFTs: |L|^2 + |R|^2 per bin, averaged over the two channels
    for (let b = 0; b <= half; b++) {
      const nb2 = (N - b) % N;
      const xr = re[b], xi = im[b], yr = re[nb2], yi = -im[nb2];
      const lr = 0.5 * (xr + yr), li = 0.5 * (xi + yi);
      const rr = 0.5 * (xi - yi), ri = -0.5 * (xr - yr);
      pw[b] = 0.5 * (lr * lr + li * li + rr * rr + ri * ri) * norm;
    }
    for (let j = 0; j < nb; j++) {
      let acc = 0;
      for (let b = ranges[j][0]; b < ranges[j][1]; b++) acc += pw[b];
      frames[fi * nb + j] = acc;
      ltas[j] += acc;
    }
    if ((fi & 63) === 0) post(fi / nFrames);
  }
  for (let j = 0; j < nb; j++) ltas[j] = J.db(ltas[j] / nFrames);
  post(1);
  return { bands: STEM_BANDS, hop: hop / sampleRate, nFrames, frames, ltas: Array.from(ltas, (v) => Math.round(v * 10) / 10) };
}

// ------------------------------------------------------------------ stems: masking between every pair
// Simplified energetic-masking model: each stem's band energy is spread across neighbouring
// bands (upward -15 dB/oct, downward -30 dB/oct, -6 dB offset) to give its masking threshold.
// For maskee B in band b, audibility loss = 10*log10(1 + T_A / P_B), counted only while B is
// actually playing in that band.
function clash(stems, nb, post) {
  const nF = Math.min(...stems.map((s) => s.nFrames));
  const S = stems.length;
  const UP = -2.5, DOWN = -5, OFFSET = -6, SPAN = 12;
  const kernel = new Float64Array(2 * SPAN + 1);
  for (let d = -SPAN; d <= SPAN; d++) kernel[d + SPAN] = Math.pow(10, ((d >= 0 ? UP * d : DOWN * -d) + OFFSET) / 10);

  // per stem: masking threshold + activity
  const thr = [], act = [];
  stems.forEach((st, si) => {
    const P = st.frames;
    const T = new Float32Array(nF * nb), A = new Uint8Array(nF * nb);
    let maxFrame = 0;
    const frameTot = new Float64Array(nF);
    for (let t = 0; t < nF; t++) { let s2 = 0; for (let b = 0; b < nb; b++) s2 += P[t * nb + b]; frameTot[t] = s2; if (s2 > maxFrame) maxFrame = s2; }
    const playGate = maxFrame * 1e-4; // within 40 dB of the stem's loudest frame
    for (let t = 0; t < nF; t++) {
      const row = t * nb;
      let bandMax = 0;
      for (let b = 0; b < nb; b++) if (P[row + b] > bandMax) bandMax = P[row + b];
      const playing = frameTot[t] > playGate;
      for (let b = 0; b < nb; b++) {
        let acc = 0;
        for (let d = -SPAN; d <= SPAN; d++) { const j = b - d; if (j >= 0 && j < nb) acc += P[row + j] * kernel[d + SPAN]; }
        T[row + b] = acc;
        A[row + b] = playing && P[row + b] > bandMax * 10 ** -3.5 && P[row + b] > 1e-10 ? 1 : 0; // within 35 dB of the frame's strongest band
      }
    }
    thr.push(T); act.push(A);
    post(0.3 * (si + 1) / S);
  });

  const pairs = [];
  let done = 0;
  for (let a = 0; a < S; a++) {
    for (let bI = 0; bI < S; bI++) {
      if (a === bI) continue;
      const TA = thr[a], PB = stems[bI].frames, AB = act[bI];
      const sev = new Float32Array(nb), frac = new Float32Array(nb), bAct = new Float32Array(nb), worst = new Int32Array(nb).fill(-1);
      for (let b = 0; b < nb; b++) {
        let sum = 0, cnt = 0, hits = 0, wl = 0;
        for (let t = 0; t < nF; t++) {
          const k = t * nb + b;
          if (!AB[k]) continue;
          cnt++;
          const loss = 10 * Math.log10(1 + TA[k] / PB[k]);
          const l = loss > 15 ? 15 : loss;
          sum += l;
          if (l >= 3) hits++;
          if (l > wl) { wl = l; worst[b] = t; }
        }
        sev[b] = cnt ? sum / cnt : 0;
        frac[b] = cnt ? hits / cnt : 0;
        bAct[b] = cnt / nF;
      }
      pairs.push({ masker: a, maskee: bI, sev, frac, bAct, worst });
      post(0.3 + 0.7 * (++done) / (S * (S - 1)));
    }
  }
  return { nFrames: nF, pairs };
}

self.onmessage = (e) => {
  const { id, type = 'full' } = e.data;
  let last = 0;
  const post = (p) => { if (p - last >= 0.02 || p === 1) { last = p; self.postMessage({ id, progress: p }); } };
  try {
    if (type === 'full') {
      const { sampleRate, channels } = e.data;
      const L = channels[0], R = channels[1] || channels[0];
      const result = analyse(sampleRate, L, R, post);
      self.postMessage({ id, result }, [result.spectrogram.data.buffer]);
    } else if (type === 'stem') {
      const { sampleRate, channels } = e.data;
      const result = stemFrames(sampleRate, channels[0], channels[1] || channels[0], post);
      self.postMessage({ id, result }, [result.frames.buffer]);
    } else if (type === 'clash') {
      const result = clash(e.data.stems, e.data.nBands, post);
      self.postMessage({ id, result });
    } else {
      throw new Error('Unknown job type ' + type);
    }
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
