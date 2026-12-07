/* WAV -> FLAC (lossless), in a Web Worker so the page stays responsive.
   postMessage({ buffer: ArrayBuffer of a .wav })  ->  { progress: 0..1 } ... { flac: ArrayBuffer, info } | { error }
   Supports PCM 16/24-bit and 32-bit float (float is stored as 24-bit; samples past full scale are
   clipped and counted in info.clipped). Fixed predictors (orders 0-4) + partitioned Rice coding,
   with the best stereo decorrelation per block (left/right, left/side, side/right, mid/side).
   Also loads in Node for tests: module.exports = { parseWav, encodeFlac }. */
'use strict';

function parseWav(buf) {
  const dv = new DataView(buf);
  const tag = (o) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  if (buf.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let o = 12, fmt = null, data = null;
  while (o + 8 <= buf.byteLength) {
    const id = tag(o), size = dv.getUint32(o + 4, true);
    if (id === 'fmt ') {
      let format = dv.getUint16(o + 8, true);
      const channels = dv.getUint16(o + 10, true), rate = dv.getUint32(o + 12, true), bits = dv.getUint16(o + 22, true);
      if (format === 0xFFFE && size >= 40) format = dv.getUint16(o + 32, true); // WAVE_FORMAT_EXTENSIBLE sub-format
      fmt = { format, channels, rate, bits };
    } else if (id === 'data') {
      data = { offset: o + 8, size: Math.min(size, buf.byteLength - o - 8) };
      break;
    }
    o += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error('WAV file is missing its format or data');
  const { format, channels, rate, bits } = fmt;
  if (channels < 1 || channels > 2) throw new Error('Only mono or stereo WAV files can be converted');
  if (rate < 1 || rate > 655350) throw new Error('Unsupported sample rate');
  const isFloat = format === 3;
  if (!(format === 1 && (bits === 16 || bits === 24)) && !(isFloat && bits === 32)) {
    throw new Error(`Unsupported WAV format (${isFloat ? 'float' : 'PCM'} ${bits}-bit): export 16 or 24-bit PCM, or 32-bit float`);
  }
  const bps = bits === 16 ? 16 : 24;
  const frameBytes = channels * bits / 8;
  const frames = Math.floor(data.size / frameBytes);
  const ch = Array.from({ length: channels }, () => new Int32Array(frames));
  let clipped = 0;
  let p = data.offset;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      let v;
      if (bits === 16) { v = dv.getInt16(p, true); p += 2; }
      else if (bits === 24) { v = dv.getUint8(p) | (dv.getUint8(p + 1) << 8) | (dv.getInt8(p + 2) << 16); p += 3; }
      else {
        const f = dv.getFloat32(p, true); p += 4;
        v = Math.round(f * 8388608);
        if (v > 8388607) { v = 8388607; clipped++; } else if (v < -8388608) { v = -8388608; clipped++; }
      }
      ch[c][i] = v;
    }
  }
  return { channels: ch, rate, bps, frames, sourceBits: bits, float: isFloat, clipped };
}

// ------------------------------------------------------------------ bit writer
class Bits {
  constructor(size) { this.buf = new Uint8Array(size); this.pos = 0; this.acc = 0; this.n = 0; }
  grow(need) {
    if (this.pos + need + 8 <= this.buf.length) return;
    const b = new Uint8Array(Math.max(this.buf.length * 2, this.pos + need + 1024));
    b.set(this.buf.subarray(0, this.pos)); this.buf = b;
  }
  write(v, bits) { // up to 32 bits, v taken as unsigned in its low `bits`
    if (bits === 0) return;
    if (bits > 24) { this.write(Math.floor(v / 0x1000000) & ((1 << (bits - 24)) - 1), bits - 24); bits = 24; v &= 0xFFFFFF; }
    this.grow(4);
    this.acc = (this.acc * (1 << bits)) + (v & ((1 << bits) - 1)) ; this.n += bits;
    while (this.n >= 8) { this.n -= 8; this.buf[this.pos++] = Math.floor(this.acc / (1 << this.n)) & 255; this.acc &= (1 << this.n) - 1; }
  }
  writeSigned(v, bits) { this.write(v < 0 ? v + 2 ** bits : v, bits); }
  unary(q) { // q zeros then a one
    while (q >= 24) { this.write(0, 24); q -= 24; }
    this.write(1, q + 1);
  }
  rice(v, k) {
    const u = v >= 0 ? v * 2 : -v * 2 - 1;
    const q = Math.floor(u / (1 << k));
    this.unary(q);
    if (k) this.write(u & ((1 << k) - 1), k);
  }
  align() { if (this.n) this.write(0, 8 - this.n); }
  get length() { return this.pos; }
}

const CRC8 = new Uint8Array(256), CRC16 = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xFF : (c << 1) & 0xFF;
  CRC8[i] = c;
  let d = i << 8;
  for (let j = 0; j < 8; j++) d = d & 0x8000 ? ((d << 1) ^ 0x8005) & 0xFFFF : (d << 1) & 0xFFFF;
  CRC16[i] = d;
}
const crc8 = (b, s, e) => { let c = 0; for (let i = s; i < e; i++) c = CRC8[c ^ b[i]]; return c; };
const crc16 = (b, s, e) => { let c = 0; for (let i = s; i < e; i++) c = ((c << 8) & 0xFFFF) ^ CRC16[(c >> 8) ^ b[i]]; return c; };

// ------------------------------------------------------------------ subframes
const MAX_PART = 8;

/** residual for a fixed predictor of `order` (FLAC spec), from sample `order` on */
function fixedResidual(x, n, order, out) {
  for (let i = order; i < n; i++) {
    let r;
    switch (order) {
      case 0: r = x[i]; break;
      case 1: r = x[i] - x[i - 1]; break;
      case 2: r = x[i] - 2 * x[i - 1] + x[i - 2]; break;
      case 3: r = x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3]; break;
      default: r = x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4];
    }
    out[i - order] = r;
  }
  return n - order;
}

/** best Rice partitioning for residual r (length m, block n, predictor order): { bits, order, params } */
function bestRice(r, m, n, order) {
  let best = null;
  let maxPo = 0;
  while (maxPo < MAX_PART && (n % (2 << maxPo)) === 0 && (n >> (maxPo + 1)) > order) maxPo++;
  for (let po = 0; po <= maxPo; po++) {
    const parts = 1 << po, psize = n >> po;
    let bits = 0;
    const params = [];
    let idx = 0, ok = true;
    for (let p = 0; p < parts; p++) {
      const cnt = p === 0 ? psize - order : psize;
      if (cnt < 0) { ok = false; break; }
      let sum = 0;
      for (let i = 0; i < cnt; i++) { const v = r[idx + i]; sum += v >= 0 ? v * 2 : -v * 2 - 1; }
      // choose k near log2(mean); check neighbours exactly
      let k0 = cnt ? Math.max(0, Math.floor(Math.log2(sum / cnt + 1))) : 0;
      let bestK = 0, bestB = Infinity;
      for (let k = Math.max(0, k0 - 1); k <= Math.min(30, k0 + 1); k++) {
        // bits = cnt*(k+1) + sum(u >> k)
        let b = cnt * (k + 1);
        if (k === 0) b += sum;
        else for (let i = 0; i < cnt; i++) { const v = r[idx + i]; b += Math.floor((v >= 0 ? v * 2 : -v * 2 - 1) / (1 << k)); }
        if (b < bestB) { bestB = b; bestK = k; }
      }
      params.push(bestK);
      bits += bestB + 5; // 5-bit parameter (method 1)
      idx += cnt;
    }
    if (!ok) continue;
    bits += 2 + 4; // method + partition order
    if (!best || bits < best.bits) best = { bits, order: po, params };
  }
  return best;
}

/** plans one channel's subframe: { type, bits, wasted, ... } */
function planSubframe(x0, n, bps, scratch) {
  let constant = true;
  for (let i = 1; i < n; i++) if (x0[i] !== x0[0]) { constant = false; break; }
  if (constant) return { type: 'const', bits: 8 + bps, v: x0[0], wasted: 0 };
  // "wasted bits": low bits that are zero in every sample (e.g. 16-bit audio in a 24-bit file)
  let or = 0;
  for (let i = 0; i < n; i++) or |= x0[i];
  let wasted = 0;
  while (wasted < bps - 1 && !(or & (1 << wasted))) wasted++;
  let x = x0;
  if (wasted) { x = new Int32Array(n); for (let i = 0; i < n; i++) x[i] = x0[i] >> wasted; bps -= wasted; }
  const plan = planShifted(x, n, bps, scratch);
  plan.wasted = wasted; plan.x = x;
  if (wasted) plan.bits += wasted; // unary count in the header
  return plan;
}

function planShifted(x, n, bps, scratch) {
  let best = { type: 'verbatim', bits: 8 + n * bps };
  void bps;
  for (let order = 0; order <= 4 && order < n; order++) {
    const m = fixedResidual(x, n, order, scratch);
    // residuals must fit the encoder's 32-bit maths; anything wild stays verbatim
    let big = false;
    for (let i = 0; i < m; i++) if (Math.abs(scratch[i]) > 0x3FFFFFFF) { big = true; break; }
    if (big) continue;
    const rice = bestRice(scratch, m, n, order);
    if (!rice) continue;
    const bits = 8 + order * bps + rice.bits;
    if (bits < best.bits) best = { type: 'fixed', bits, order, rice };
  }
  return best;
}

function writeSubframe(w, x, n, bps, plan, scratch) {
  if (plan.type === 'const') { w.write(0, 8); w.writeSigned(plan.v, bps); return; }
  const wb = plan.wasted ? 1 : 0;
  const head = (type) => { w.write(type | wb, 8); if (wb) w.unary(plan.wasted - 1); };
  if (plan.wasted) { x = plan.x; bps -= plan.wasted; }
  if (plan.type === 'verbatim') { head(0b00000010); for (let i = 0; i < n; i++) w.writeSigned(x[i], bps); return; }
  const { order, rice } = plan;
  head(0b00010000 | (order << 1)); // 0 + 001xxx (FIXED, order) + wasted-bits flag
  for (let i = 0; i < order; i++) w.writeSigned(x[i], bps);
  fixedResidual(x, n, order, scratch);
  w.write(1, 2); // Rice coding, 5-bit parameters
  w.write(rice.order, 4);
  const parts = 1 << rice.order, psize = n >> rice.order;
  let idx = 0;
  for (let p = 0; p < parts; p++) {
    const cnt = p === 0 ? psize - order : psize, k = rice.params[p];
    w.write(k, 5);
    for (let i = 0; i < cnt; i++) w.rice(scratch[idx + i], k);
    idx += cnt;
  }
}

// ------------------------------------------------------------------ stream
const RATE_CODE = { 88200: 1, 176400: 2, 192000: 3, 8000: 4, 16000: 5, 22050: 6, 24000: 7, 32000: 8, 44100: 9, 48000: 10, 96000: 11 };

function utf8Num(v) { // FLAC frame number, UTF-8 style: 1 byte < 2^7, 2 < 2^11, 3 < 2^16 ... 7 bytes < 2^36
  if (v < 0x80) return [v];
  const n = v < 0x800 ? 2 : v < 0x10000 ? 3 : v < 0x200000 ? 4 : v < 0x4000000 ? 5 : v < 0x80000000 ? 6 : 7;
  const out = [];
  for (let i = 1; i < n; i++) { out.unshift(0x80 | (v % 64)); v = Math.floor(v / 64); }
  out.unshift(((0xFF << (8 - n)) & 0xFF) | v);
  return out;
}

function encodeFlac(wav, onProgress) {
  const { channels, rate, bps, frames } = wav;
  const nch = channels.length;
  const BLOCK = 4096;
  const w = new Bits(Math.max(1024, Math.floor(frames * nch * bps / 8 * 0.7)));
  // fLaC + STREAMINFO (last metadata block)
  [0x66, 0x4C, 0x61, 0x43].forEach((b) => w.write(b, 8));
  w.write(1, 1); w.write(0, 7); w.write(34, 24);
  w.write(BLOCK, 16); w.write(BLOCK, 16);
  w.write(0, 24); w.write(0, 24); // min/max frame size unknown
  w.write(rate, 20); w.write(nch - 1, 3); w.write(bps - 1, 5);
  w.write(Math.floor(frames / 0x100000000), 4); w.write(frames >>> 0, 32);
  for (let i = 0; i < 16; i++) w.write(0, 8); // MD5 not computed (allowed: all zero)

  const scratch = new Int32Array(BLOCK);
  const side = new Int32Array(BLOCK), mid = new Int32Array(BLOCK);
  const rateCode = RATE_CODE[rate];
  const bpsCode = bps === 16 ? 4 : 6;
  let frameNo = 0;
  for (let start = 0; start < frames; start += BLOCK, frameNo++) {
    const n = Math.min(BLOCK, frames - start);
    const L = channels[0].subarray(start, start + n);
    const R = nch > 1 ? channels[1].subarray(start, start + n) : null;
    let assign, subs;
    if (nch === 1) {
      assign = 0; subs = [{ x: L, bps, plan: planSubframe(L, n, bps, scratch) }];
    } else {
      for (let i = 0; i < n; i++) { side[i] = L[i] - R[i]; mid[i] = (L[i] + R[i]) >> 1; }
      const pL = planSubframe(L, n, bps, scratch), pR = planSubframe(R, n, bps, scratch);
      const pS = planSubframe(side, n, bps + 1, scratch), pM = planSubframe(mid, n, bps, scratch);
      const opts = [
        { assign: 1, bits: pL.bits + pR.bits, subs: [{ x: L, bps, plan: pL }, { x: R, bps, plan: pR }] },
        { assign: 8, bits: pL.bits + pS.bits, subs: [{ x: L, bps, plan: pL }, { x: side, bps: bps + 1, plan: pS }] },
        { assign: 9, bits: pS.bits + pR.bits, subs: [{ x: side, bps: bps + 1, plan: pS }, { x: R, bps, plan: pR }] },
        { assign: 10, bits: pM.bits + pS.bits, subs: [{ x: mid, bps, plan: pM }, { x: side, bps: bps + 1, plan: pS }] },
      ];
      const b = opts.reduce((a, c) => (c.bits < a.bits ? c : a));
      assign = b.assign; subs = b.subs;
    }
    // frame header
    const fs = w.length;
    w.write(0x3FFE, 14); w.write(0, 1); w.write(0, 1); // sync, reserved, fixed block size
    const bsCode = n === BLOCK ? 12 : (n <= 256 ? 6 : 7);
    w.write(bsCode, 4);
    w.write(rateCode || 0, 4);
    w.write(assign, 4); w.write(bpsCode, 3); w.write(0, 1);
    utf8Num(frameNo).forEach((b) => w.write(b, 8));
    if (bsCode === 6) w.write(n - 1, 8); else if (bsCode === 7) w.write(n - 1, 16);
    w.write(crc8(w.buf, fs, w.length), 8);
    for (const s of subs) writeSubframe(w, s.x, n, s.bps, s.plan, scratch);
    w.align();
    w.write(crc16(w.buf, fs, w.length), 16);
    if (onProgress && frameNo % 64 === 0) onProgress(start / frames);
  }
  return w.buf.slice(0, w.length).buffer;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseWav, encodeFlac };
} else {
  self.onmessage = (e) => {
    try {
      const wav = parseWav(e.data.buffer);
      let last = 0;
      const flac = encodeFlac(wav, (p) => { if (p - last > 0.02) { last = p; self.postMessage({ progress: p }); } });
      self.postMessage({ flac, info: { rate: wav.rate, bits: wav.sourceBits, float: wav.float, clipped: wav.clipped, frames: wav.frames, channels: wav.channels.length } }, [flac]);
    } catch (err) {
      self.postMessage({ error: err.message || String(err) });
    }
  };
}
