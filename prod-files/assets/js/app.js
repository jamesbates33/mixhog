/* MixHog: player, real-time EQ, and the mix/master tools (the same code plays the Jambi album site). */
(() => {
  'use strict';
  const J = window.JAMBI;

  // ======================================================================= utils
  const { $, $$, h, fmtTime, fmt, fmtSize, clamp, dbp, fmtSide, css, COLORS, loadColors, fitCanvas } = J.ui;
  // cache-busting query of this script (index.php ?v=), reused for the analysis worker
  const ASSET_V = (() => { try { return new URL(document.currentScript.src).search; } catch (e) { return ''; } })();

  let toastTimer;
  function toast(msg, isError = false) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, isError ? 5000 : 2600);
  }


  // ======================================================================= api
  // A project on this device (local storage mode, local-store.js) answers the project endpoints
  // itself, with the same JSON as the server; published projects and accounts stay on the server.
  const LOCAL = window.JAMBI_LOCAL;
  const isLocal = (url) => !!(state.local && LOCAL && LOCAL.handles(url));
  async function getJSON(url) {
    if (isLocal(url)) return LOCAL.handle('GET', url);
    const r = await fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    const d = await r.json().catch(() => ({ error: `Unexpected response (${r.status})` }));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    // free accounts: tracks / references whose audio is in this browser (device: true) get its copy
    if (LOCAL && (d.tracks || d.refs)) await LOCAL.fillDevice(d);
    return d;
  }

  // Free accounts (plan free): the server gets the file's name and size, this browser keeps the file
  // (local-store.js "device"). An upload_id "dev:<n>" from sendAudio() is bound to the new row's id.
  async function devicePost(url, fields, onProgress) {
    const f = { ...fields };
    const up = /^dev:\d+$/.test(String(fields.upload_id || '')) ? fields.upload_id : null;
    if (up) { const info = await LOCAL.deviceUploadInfo(up); delete f.upload_id; f.device_name = info.name; f.device_size = info.size; }
    const doomed = fields.action === 'delete_project' ? state.tracks.map((t) => t.id) : [];
    const d = await serverPost(url, f, onProgress);
    if (up) {
      const isRef = fields.action === 'add_ref';
      const id = isRef ? d.ref_id : fields.action === 'add_track' ? d.track_id : Number(fields.id);
      const t = !isRef && (d.tracks || []).find((x) => x.id === id);
      if (id) await LOCAL.bindDevice(up, isRef ? 'ref' : 'track', id, t ? t.version : 1);
    }
    if (fields.action === 'delete_track') await LOCAL.dropDevice('track', fields.id);
    if (fields.action === 'delete_ref') await LOCAL.dropDevice('ref', fields.id);
    for (const id of doomed) await LOCAL.dropDevice('track', id);
    return LOCAL.fillDevice(d);
  }
  function post(url, fields, onProgress) {
    // any account: some projects / references keep their audio in this browser (devicePost is a
    // plain post plus the bookkeeping for those)
    if (LOCAL && !state.local && state.session && state.session.user && /api\/admin\.php$/.test(url)) return devicePost(url, fields, onProgress);
    return serverPost(url, fields, onProgress);
  }
  function serverPost(url, fields, onProgress) {
    if (isLocal(url)) {
      const f = { ...fields };
      if (state.projectId && f.project_id == null) f.project_id = state.projectId;
      return LOCAL.handle('POST', url, f).then((d) => { if (d.storage) showStorage(d.storage); return d; });
    }
    return new Promise((resolve, reject) => {
      const fd = new FormData();
      // every write is about the project on screen (the server checks it's yours)
      if (state.projectId && fields.project_id == null) fd.append('project_id', state.projectId);
      for (const [k, v] of Object.entries(fields)) if (v != null) fd.append(k, v);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      if (state.csrf) xhr.setRequestHeader('X-CSRF-Token', state.csrf);
      xhr.responseType = 'json';
      if (onProgress) xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onload = () => {
        const d = xhr.response || {};
        if (xhr.status === 401 && state.admin) { toast('Session expired, please log in again', true); }
        if (xhr.status >= 200 && xhr.status < 300) { if (d.storage) showStorage(d.storage); resolve(d); }
        else {
          const err = new Error(d.error || (xhr.status === 413 ? 'File too large for the server' : `HTTP ${xhr.status}`));
          err.status = xhr.status; err.code = d.code;
          reject(err);
        }
      };
      xhr.onerror = () => reject(new Error('Network error'));
      xhr.send(fd);
    });
  }

  // ---- audio uploads: WAV -> FLAC (lossless) in a worker, then 8 MB chunks (api/upload.php).
  // Returns the upload_id to pass to admin.php instead of the file. onStatus(text, 0..1).
  function wavToFlac(file, onStatus) {
    return new Promise((resolve, reject) => {
      file.arrayBuffer().then((buffer) => {
        const w = new Worker('assets/js/flac-worker.js' + ASSET_V);
        w.onmessage = (e) => {
          const d = e.data;
          if (d.progress != null) { onStatus('Converting to FLAC', d.progress); return; }
          w.terminate();
          if (d.error) reject(new Error(d.error));
          else {
            if (d.info.clipped) toast(`${file.name}: ${d.info.clipped} samples went past full scale in the 32-bit float WAV and were clipped when stored as 24-bit FLAC`, true);
            resolve(new File([d.flac], file.name.replace(/\.wav$/i, '') + '.flac', { type: 'audio/flac' }));
          }
        };
        w.onerror = (e) => { w.terminate(); reject(new Error('Converting to FLAC failed: ' + (e.message || 'worker error'))); };
        w.postMessage({ buffer }, [buffer]);
      }, reject);
    });
  }
  // toServer: upload even in a "this computer" project (moving it to the cloud)
  async function sendAudio(file, kind, onStatus, replaceId, toServer) {
    if (/\.wav$/i.test(file.name)) file = await wavToFlac(file, onStatus);
    if (state.local) { onStatus('Saving', 1); return LOCAL.putUpload(file, kind, replaceId); }
    // tracks follow their project; references follow the account (free = this browser)
    if (!toServer && (kind === 'ref' ? state.refsDevice : state.deviceAudio)) { onStatus('Saving', 1); return LOCAL.putUpload(file, kind, replaceId, true); }
    const init = await post('api/upload.php', { action: 'init', name: file.name, size: file.size, kind, replace_id: replaceId || '' });
    const id = init.upload_id, step = init.chunk;
    try {
      for (let off = 0; off < file.size; off += step) {
        const part = file.slice(off, Math.min(off + step, file.size));
        await post('api/upload.php', { action: 'chunk', upload_id: id, offset: off, chunk: part },
          (p) => onStatus('Uploading', (off + p * part.size) / file.size));
      }
    } catch (err) {
      post('api/upload.php', { action: 'abort', upload_id: id }).catch(() => {});
      throw err;
    }
    onStatus('Saving', 1);
    return id;
  }
  const statusText = (t, p) => `${t} ${Math.round(p * 100)}%…`;
  // ---- anonymous usage counter (api/ping.php): an event name and, for tracks_added, a count.
  // Nothing about the files or the person is sent. The admin's own use isn't counted.
  const PING_ONCE = new Set(['open_local', 'open_account', 'album_view', 'compare', 'plugin_download']);
  const pinged = new Set();
  function ping(event, extra) {
    if (document.body.dataset.site !== 'app' || !navigator.sendBeacon) return;
    if (state.session && state.session.admin) return;
    if (PING_ONCE.has(event)) { if (pinged.has(event)) return; pinged.add(event); }
    const fd = new FormData();
    fd.append('event', event);
    for (const [k, v] of Object.entries(extra || {})) fd.append(k, String(v));
    try { navigator.sendBeacon('api/ping.php', fd); } catch (e) { /* never matters */ }
  }
  // script errors from our own files (not browser extensions), each message once, at most 5 a page
  const errorsSent = new Set();
  function pingError(msg, fromUs) {
    msg = String(msg || '').slice(0, 300);
    if (!fromUs || !msg || errorsSent.has(msg) || errorsSent.size >= 5) return;
    errorsSent.add(msg);
    ping('js_error', { msg });
  }
  window.addEventListener('error', (e) => pingError(e.message, !!e.filename && e.filename.startsWith(location.origin)));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    pingError(r && r.message ? r.message : r, !!(r && r.stack && r.stack.includes(location.origin)));
  });

  // storage meter (accounts.js draws it)
  function showStorage(st) {
    if (!st) return;
    // a project whose audio is in this browser: show this browser's storage
    if ((st.device || state.deviceAudio) && !st.local && LOCAL) { LOCAL.storage().then(showStorage).catch(() => {}); return; }
    state.storage = st;
    document.dispatchEvent(new CustomEvent('jambi:storage', { detail: st }));
  }

  function fileDuration(file) {
    return new Promise((resolve) => {
      const a = new Audio();
      const url = URL.createObjectURL(file);
      const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
      a.preload = 'metadata';
      a.onloadedmetadata = () => done(isFinite(a.duration) ? a.duration : null);
      a.onerror = () => done(null);
      setTimeout(() => done(null), 8000);
      a.src = url;
    });
  }

  // ======================================================================= state
  const state = {
    settings: { artist: '', album_title: '', allow_downloads: true, eq_detail: 3 },
    tracks: [],
    current: -1,
    admin: false,
    csrf: null,
    refs: [],
    refId: '',
    refLoadedId: '',
    ab: 'track',
    eqView: 'sum',
    showTarget: true,
    // the genre is remembered per browser; a reference target lasts for the visit
    target: (() => { try { const v = localStorage.getItem('mixhog-target'); return J.isGenre(v) ? v : 'altrock'; } catch (e) { return 'altrock'; } })(),
    analysis: new Map(),   // key -> result
    reportKey: null,
    reportSrc: 'mix',      // full-track report shows the mix or the loaded reference
    tab: 'analysis',
  };

  // Two "decks" for the album so release mode can start the next track without a gap.
  const decks = [$('#audio-track'), $('#audio-track-2')];
  let deckIdx = 0;
  const trk = () => decks[deckIdx];
  const otherDeck = () => decks[1 - deckIdx];
  const elRef = $('#audio-ref');
  const activeEl = () => (state.ab === 'ref' ? elRef : trk());

  // Extra local players (local compare) register here so only one source plays at a time.
  const extraMedia = new Set();
  const allMedia = () => [...decks, elRef, ...extraMedia];
  const anyPlaying = () => allMedia().some((m) => !m.paused);
  function pauseOthers(except) {
    allMedia().forEach((m) => {
      if (m === except || m.paused) return;
      if (except && except.dataset.group && m.dataset.group === except.dataset.group) return;
      m.pause();
    });
  }
  function attachMedia(el, group) {
    engine.ensure();
    if (group) el.dataset.group = group;
    if (!el._jGain) {
      el._jSrc = engine.ctx.createMediaElementSource(el);
      el._jGain = engine.ctx.createGain();
      el._jSrc.connect(el._jGain).connect(engine.bus);
      el.addEventListener('play', () => { pauseOthers(el); if (engine.ctx.state === 'suspended') engine.ctx.resume(); updatePlayState(); });
      el.addEventListener('pause', updatePlayState);
    }
    extraMedia.add(el);
    return el._jGain;
  }

  // ======================================================================= audio engine
  const WORKLET = `
  class JambiMeter extends AudioWorkletProcessor {
    constructor(o) {
      super();
      const k = o.processorOptions.k;
      this.c = [k[0].b[0], k[0].b[1], k[0].b[2], k[0].a[1], k[0].a[2], k[1].b[0], k[1].b[1], k[1].b[2], k[1].a[1], k[1].a[2]];
      this.s = new Float64Array(16);
      this.seg = Math.round(sampleRate / 10);
      this.reset();
    }
    reset() { this.n = 0; this.zl = 0; this.zr = 0; this.pk = 0; this.ll = 0; this.rr = 0; this.lr = 0; }
    process(inputs) {
      const inp = inputs[0];
      if (!inp || !inp.length) return true;
      const L = inp[0], R = inp.length > 1 ? inp[1] : inp[0], c = this.c, s = this.s;
      for (let i = 0; i < L.length; i++) {
        const l = L[i], r = R[i];
        let y = c[0] * l + c[1] * s[0] + c[2] * s[1] - c[3] * s[2] - c[4] * s[3];
        s[1] = s[0]; s[0] = l; s[3] = s[2]; s[2] = y;
        let z = c[5] * y + c[6] * s[4] + c[7] * s[5] - c[8] * s[6] - c[9] * s[7];
        s[5] = s[4]; s[4] = y; s[7] = s[6]; s[6] = z;
        this.zl += z * z;
        y = c[0] * r + c[1] * s[8] + c[2] * s[9] - c[3] * s[10] - c[4] * s[11];
        s[9] = s[8]; s[8] = r; s[11] = s[10]; s[10] = y;
        z = c[5] * y + c[6] * s[12] + c[7] * s[13] - c[8] * s[14] - c[9] * s[15];
        s[13] = s[12]; s[12] = y; s[15] = s[14]; s[14] = z;
        this.zr += z * z;
        this.ll += l * l; this.rr += r * r; this.lr += l * r;
        const a = l < 0 ? -l : l, b = r < 0 ? -r : r;
        if (a > this.pk) this.pk = a;
        if (b > this.pk) this.pk = b;
        if (++this.n >= this.seg) {
          this.port.postMessage([this.zl / this.n, this.zr / this.n, this.pk, this.ll, this.rr, this.lr]);
          this.reset();
        }
      }
      return true;
    }
  }
  registerProcessor('jambi-meter', JambiMeter);`;

  // Blackman window mean-square: converts AnalyserNode bin powers to signal power (dB RMS)
  const AN_CAL = 2 / (0.42 * 0.42 + 0.5 * 0.5 / 2 + 0.08 * 0.08 / 2);

  const engine = {
    ctx: null,
    volume: 0.85,
    ensure() {
      if (this.ctx) return this.ctx;
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC({ latencyHint: 'playback' });
      this.ctx = ctx;
      const gain = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
      const analyser = (size) => { const a = ctx.createAnalyser(); a.fftSize = size; a.smoothingTimeConstant = 0; a.minDecibels = -140; a.maxDecibels = 0; return a; };

      this.refSrc = ctx.createMediaElementSource(elRef);
      this.trackGain = gain(1);
      this.refGain = gain(1);
      this.bus = gain(1);
      decks.forEach((d) => ctx.createMediaElementSource(d).connect(this.trackGain));
      this.trackGain.connect(this.bus);
      this.refSrc.connect(this.refGain).connect(this.bus);
      this.sink = gain(0);
      this.sink.connect(ctx.destination);

      // ---- analysis taps (measure the real signal, before monitoring tools)
      const sp = ctx.createChannelSplitter(2);
      this.bus.connect(sp);
      const mid = gain(1), side = gain(1);
      const mL = gain(0.5), mR = gain(0.5), sL = gain(0.5), sR = gain(-0.5);
      sp.connect(mL, 0); sp.connect(mR, 1); sp.connect(sL, 0); sp.connect(sR, 1);
      mL.connect(mid); mR.connect(mid); sL.connect(side); sR.connect(side);
      this.anMid = analyser(8192); this.anSide = analyser(8192);
      mid.connect(this.anMid); side.connect(this.anSide);
      this.anL = analyser(2048); this.anR = analyser(2048);
      sp.connect(this.anL, 0); sp.connect(this.anR, 1);
      [this.anMid, this.anSide, this.anL, this.anR].forEach((a) => a.connect(this.sink));

      // ---- monitoring: band solo + stereo/mono/side matrix + volume
      this.dry = gain(1);
      this.solo = gain(0);
      // band match preview (J.matchEq): one peaking bell per 1/3-octave band, 0 dB = untouched
      this.match = J.BANDS.map((f) => { const b = ctx.createBiquadFilter(); b.type = 'peaking'; b.frequency.value = Math.min(f, ctx.sampleRate * 0.49); b.gain.value = 0; return b; });
      this.matchLevel = gain(1);
      let mNode = this.bus;
      this.match.forEach((b) => { mNode.connect(b); mNode = b; });
      mNode.connect(this.matchLevel);
      this.matchLevel.connect(this.dry);
      const bq = (type) => { const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = Math.SQRT1_2; return f; };
      // band solo: up to J.SOLO_RUNS ranges side by side, each HP+HP+LP+LP into its own on/off gain
      this.soloChains = Array.from({ length: J.SOLO_RUNS }, () => {
        const c = { hp: [bq('highpass'), bq('highpass')], lp: [bq('lowpass'), bq('lowpass')], g: gain(0) };
        this.matchLevel.connect(c.hp[0]).connect(c.hp[1]).connect(c.lp[0]).connect(c.lp[1]).connect(c.g).connect(this.solo);
        return c;
      });
      const mon = gain(1);
      this.dry.connect(mon); this.solo.connect(mon);
      const sp2 = ctx.createChannelSplitter(2);
      mon.connect(sp2);
      const mg = ctx.createChannelMerger(2);
      this.mx = { LL: gain(1), RL: gain(0), LR: gain(0), RR: gain(1) };
      sp2.connect(this.mx.LL, 0); this.mx.LL.connect(mg, 0, 0);
      sp2.connect(this.mx.RL, 1); this.mx.RL.connect(mg, 0, 0);
      sp2.connect(this.mx.LR, 0); this.mx.LR.connect(mg, 0, 1);
      sp2.connect(this.mx.RR, 1); this.mx.RR.connect(mg, 0, 1);
      this.master = gain(this.volume * this.volume);
      mg.connect(this.master).connect(ctx.destination);

      this.freqBuf = new Float32Array(this.anMid.frequencyBinCount);
      this.timeL = new Float32Array(this.anL.fftSize);
      this.timeR = new Float32Array(this.anR.fftSize);
      const binHz = ctx.sampleRate / this.anMid.fftSize;
      this.ranges = J.BANDS.map((fc) => {
        const [lo, hi] = J.bandEdges(fc);
        let a = Math.round(lo / binHz), b = Math.round(hi / binHz);
        a = clamp(a, 1, this.freqBuf.length - 1); b = clamp(Math.max(b, a + 1), a + 1, this.freqBuf.length);
        return [a, b];
      });
      if (state.admin) this.loadMeter();
      return ctx;
    },
    async loadMeter() {
      if (!this.ctx || this.meterNode || this.meterLoading) return;
      if (!this.ctx.audioWorklet) { console.warn('AudioWorklet unavailable (needs HTTPS)'); return; }
      this.meterLoading = true;
      try {
        const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
        await this.ctx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        this.meterNode = new AudioWorkletNode(this.ctx, 'jambi-meter', {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
          channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
          processorOptions: { k: J.kWeighting(this.ctx.sampleRate) },
        });
        this.meterNode.port.onmessage = (e) => meters.onSegment(e.data);
        this.bus.connect(this.meterNode);
        this.meterNode.connect(this.sink);
      } catch (err) {
        console.error('Meter load failed', err);
      } finally {
        this.meterLoading = false;
      }
    },
    ramp(param, v) {
      if (!this.ctx) return;
      param.setTargetAtTime(v, this.ctx.currentTime, 0.015);
    },
    setVolume(v) {
      this.volume = v;
      if (this.master) this.ramp(this.master.gain, v * v);
    },
    setListen(mode) {
      this.listen = mode;
      if (!this.ctx) return;
      const m = { stereo: [1, 0, 0, 1], mono: [0.5, 0.5, 0.5, 0.5], side: [0.5, -0.5, 0.5, -0.5] }[mode] || [1, 0, 0, 1];
      this.ramp(this.mx.LL.gain, m[0]); this.ramp(this.mx.RL.gain, m[1]);
      this.ramp(this.mx.LR.gain, m[2]); this.ramp(this.mx.RR.gain, m[3]);
    },
    // runs: [{lo, hi}] (J.soloRuns), or null / [] = off
    setSolo(runs) {
      runs = (runs || []).slice(0, J.SOLO_RUNS);
      this.soloBand = runs.length ? runs : null;
      if (!this.ctx) return;
      if (!runs.length) { this.ramp(this.dry.gain, 1); this.ramp(this.solo.gain, 0); return; }
      const nyq = this.ctx.sampleRate / 2, t = this.ctx.currentTime;
      this.soloChains.forEach((c, i) => {
        const r = runs[i];
        if (r) {
          c.hp.forEach((f) => f.frequency.setValueAtTime(r.lo, t));
          c.lp.forEach((f) => f.frequency.setValueAtTime(Math.min(r.hi, nyq * 0.95), t));
        }
        this.ramp(c.g.gain, r ? 1 : 0);
      });
      this.ramp(this.dry.gain, 0); this.ramp(this.solo.gain, 1);
    },
    // m: J.matchEq() result or null (off). Gains glide over ~0.15 s so updates don't click.
    setMatch(m) {
      this.matchM = m && state.ab !== 'ref' ? m : null;   // for the live EQ's purple line
      if (!this.ctx || !this.match) return;
      const t = this.ctx.currentTime;
      this.match.forEach((b, i) => {
        const x = m && m.filters.find((y) => y.f === J.BANDS[i]);
        if (x) b.Q.setValueAtTime(x.q, t);
        b.gain.setTargetAtTime(x ? x.g : 0, t, 0.05);
      });
      this.matchLevel.gain.setTargetAtTime(m ? Math.pow(10, m.comp / 20) : 1, t, 0.05);
    },
    setRefGain(v) { if (this.refGain) this.ramp(this.refGain.gain, v); },
    decodeCtx() {
      if (this.ctx) return this.ctx;
      if (!this._dec) this._dec = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, 1, 44100);
      return this._dec;
    },
  };

  // ======================================================================= shared report + live meters (report.js, live.js)
  // Current target curve (dB per band) and its label
  function targetCurve() {
    if (!J.isGenre(state.target)) {
      const r = state.analysis.get('ref:' + state.target);
      if (r) return { db: r.bands.map((b) => b.total), tol: J.TOLERANCE.map((t) => Math.max(2, t - 0.5)), label: 'reference', ref: r };
    }
    return J.genreTarget(J.isGenre(state.target) ? state.target : (state.lastGenre || 'altrock'));
  }

  const detail = () => (J.DETAILS.includes(Number(state.settings.eq_detail)) ? Number(state.settings.eq_detail) : 3);
  const R = J.makeReport({ targetCurve, detail, selectSolo: (id) => selectSolo(id) });
  const { alignOffset, DETAIL_LABEL, specOf, targetAt, matchOffset, buildFindings, chart, chartDraws, LOGX, freqAxis, dbAxis, polyline,
    drawTonalCurves, drawTonal, drawPlayheads, summarize, zoneDeltas, renderReport } = R;
  const Lv = J.makeLive({
    R, targetCurve, detail, playing: () => anyPlaying(),
    msView: () => state.admin && state.eqView === 'ms', showTarget: () => state.admin && state.showTarget,
  });
  const meters = Lv.meters;

  // bin powers of an analyser (calibrated so summed bins = band power)
  const livePm = { m: null, s: null };
  function readPow(an, P) {
    an.getFloatFrequencyData(engine.freqBuf);
    const buf = engine.freqBuf;
    for (let k = 0; k < buf.length; k++) P[k] = Math.pow(10, buf[k] / 10) * AN_CAL;
  }
  function updateLive(dt) {
    if (!engine.ctx) return;
    const nBins = engine.freqBuf.length;
    if (!livePm.m || livePm.m.length !== nBins) { livePm.m = new Float64Array(nBins); livePm.s = new Float64Array(nBins); }
    readPow(engine.anMid, livePm.m);
    readPow(engine.anSide, livePm.s);
    Lv.update(livePm.m, livePm.s, engine.ctx.sampleRate / engine.anMid.fftSize, dt);
  }
  const resetLive = () => Lv.reset();
  const eqCanvas = $('#eq');
  const drawEQ = () => Lv.drawEQ(eqCanvas, { showTarget: state.admin && state.showTarget, match: engine.matchM, solo: engine.soloBand });
  const scope = $('#scope');
  function drawScope() {
    if (!engine.ctx) return;
    engine.anL.getFloatTimeDomainData(engine.timeL);
    engine.anR.getFloatTimeDomainData(engine.timeR);
    Lv.drawScope(scope, engine.timeL, engine.timeR);
  }
  const lufsHist = $('#lufs-hist');
  const drawLufsHist = () => Lv.drawLufsHist(lufsHist);
  const updateReadouts = () => Lv.updateReadouts();

  // ======================================================================= main loop
  let lastT = performance.now(), lastReadout = 0, lastSpectro = 0, lastMatchEq = 0;
  function frame(t) {
    const dt = Math.min(0.1, (t - lastT) / 1000);
    lastT = t;
    updateLive(dt);
    drawEQ();
    const analysisVisible = state.admin && state.tab === 'analysis';
    if (analysisVisible && engine.ctx) {
      drawScope();
      if (t - lastReadout > 100) { lastReadout = t; updateReadouts(); drawLufsHist(); }
    }
    if (state.admin && t - lastSpectro > 66) { lastSpectro = t; drawPlayheads(); }
    if (state.matchZone && t - lastMatchEq > 1000) { lastMatchEq = t; updateBandMatch(); }
    gaplessTick();
    updateSeekUI();
    drawWave();
    requestAnimationFrame(frame);
  }

  // ======================================================================= player
  const playIcon = $('#play-icon');
  const seek = $('#seek');
  let seeking = false;

  // Upload file name -> title + bounce number.
  // "1. Artist - Song Title 7.mp3" and "Song Title 7.mp3" both give { title: 'Song Title', bounce: 7 }.
  function parseUploadName(name, artist) {
    let s = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    let num = null;
    const lead = s.match(/^(\d{1,3})\s*[.)]\s*/) || s.match(/^(\d{1,3})\s+[-–—]\s+/);
    if (lead) { num = Number(lead[1]) || null; s = s.slice(lead[0].length); }
    if (artist) {
      const a = String(artist).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      s = s.replace(new RegExp('^' + a + '\\s*[-–—]\\s*', 'i'), '');
    }
    let bounce = null;
    const m = s.match(/^(.*?\S)\s*(?:\(\s*(\d{1,6})\s*\)|[\s-]+(?:v|bounce\s*|#)?(\d{1,6}))$/i);
    if (m) { s = m[1].replace(/[\s-]+$/, ''); bounce = Number(m[2] || m[3]); }
    return { title: s.trim(), bounce, num };
  }
  const hasBounce = (t) => t && t.bounce != null;
  // bounce numbers are only ever shown to the project's owner
  const showBounce = (t) => state.admin && hasBounce(t);
  const verLabel = (t) => `v${t.version}` + (hasBounce(t) ? ` · bounce ${t.bounce}` : '');

  // free accounts: a track added in another browser has no audio here (url null)
  const NOT_HERE = 'This track\'s audio is in another browser. Add the file here in Tracks → Add audio here.';

  function trackLabel(i) {
    const t = state.tracks[i];
    return t ? `${i + 1}. ${state.settings.artist ? state.settings.artist + ' - ' : ''}${t.title}` : '';
  }

  function loadTrack(i, autoplay) {
    const t = state.tracks[i];
    if (!t) return;
    state.current = i;
    if (state.ab === 'ref') setAB('track', false);
    const od = otherDeck();
    od.pause(); od.removeAttribute('src'); od._preloaded = null;
    if (!t.url) {
      trk().pause(); trk().removeAttribute('src'); trk().load();
      afterTrackChange();
      if (autoplay) toast(NOT_HERE, true);
      return;
    }
    trk().src = t.url;
    trk().load();
    afterTrackChange();
    if (autoplay) play();
  }

  function afterTrackChange() {
    meters.reset(); resetLive();
    renderTrackList();
    updateNow();
    renderLyrics();
    waveDirty = true;
    if (state.admin) { renderReportFor(); maybeAutoMatch(); if (state.matchZone) updateBandMatch(); }
    document.dispatchEvent(new CustomEvent('jambi:trackchange'));
  }

  // Release mode: preload the next track on the spare deck and start it right as this one ends.
  function gaplessTick() {
    if (!state.settings.release_mode || state.ab !== 'track') return;
    const cur = trk(), next = state.tracks[state.current + 1];
    if (!next || !next.url || cur.paused || !isFinite(cur.duration)) return;
    const left = cur.duration - cur.currentTime, od = otherDeck();
    if (left < 20 && od._preloaded !== next.url) {
      od.preload = 'auto'; od.src = next.url; od.load(); od._preloaded = next.url;
    }
    if (left <= 0.035 && od._preloaded === next.url && od.readyState >= 3) {
      od.currentTime = 0;
      od.play().catch(() => {});
      deckIdx = 1 - deckIdx;      // old deck plays out its last few ms on its own
      od._preloaded = null;
      state.current += 1;
      afterTrackChange();
    }
  }

  async function play() {
    engine.ensure();
    engine.setListen(engine.listen || 'stereo');
    if (engine.soloBand) engine.setSolo(engine.soloBand);
    if (engine.ctx.state === 'suspended') engine.ctx.resume().catch(() => {});
    if (state.ab === 'track' && state.current < 0) {
      if (!state.tracks.length) return;
      loadTrack(0, false);
    }
    pauseOthers(activeEl());
    try { await activeEl().play(); } catch (e) { if (e.name !== 'AbortError') toast('Could not play: ' + e.message, true); }
  }
  const pause = () => activeEl().pause();
  const toggle = () => (activeEl().paused ? play() : pause());
  function next() { if (state.current < state.tracks.length - 1) loadTrack(state.current + 1, true); }
  function prev() {
    if (activeEl().currentTime > 3 || state.current <= 0) { activeEl().currentTime = 0; return; }
    loadTrack(state.current - 1, true);
  }

  function updatePlayState() {
    const playing = !activeEl().paused;
    if (!$('#play-icon')) return;
    playIcon.setAttribute('d', playing ? 'M7 5h4v14H7zM13 5h4v14h-4z' : 'M8 5v14l11-7z');
    $('#play-btn').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $('#dock-play-icon').setAttribute('d', playing ? 'M7 5h4v14H7zM13 5h4v14h-4z' : 'M8 5v14l11-7z');
    $('#dock-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $$('.track').forEach((li) => li.classList.toggle('playing', playing && state.ab === 'track' && +li.dataset.i === state.current));
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }

  function updateNow() {
    const nt = $('#now-title'), nm = $('#now-meta');
    if (state.ab === 'ref') {
      const r = state.refs.find((x) => String(x.id) === String(state.refLoadedId));
      nt.textContent = 'B · Reference: ' + (r ? r.title : '');
      nm.textContent = 'reference';
      $('#dock-title').textContent = nt.textContent;
      return;
    }
    const t = state.tracks[state.current];
    nt.textContent = t ? trackLabel(state.current) : (state.tracks.length ? 'Pick a track' : 'No tracks yet');
    nm.textContent = t ? `${state.current + 1} / ${state.tracks.length}` : '';
    $('#dock-title').textContent = nt.textContent;
    if (t && 'mediaSession' in navigator) {
      const art = state.settings.cover ? [{ src: new URL(state.settings.cover, location.href).href, sizes: '1000x1000' }] : [];
      navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: state.settings.artist, album: state.settings.album_title, artwork: art });
    }
  }

  function updateSeekUI() {
    const el = activeEl();
    const d = el.duration;
    if (!seeking) {
      const pct = isFinite(d) && d > 0 ? el.currentTime / d : 0;
      seek.value = String(Math.round(pct * 1000));
      seek.style.setProperty('--pct', pct * 100 + '%');
      $('#t-cur').textContent = fmtTime(el.currentTime);
    }
    $('#t-dur').textContent = fmtTime(isFinite(d) ? d : (state.ab === 'track' && state.tracks[state.current]?.duration) || 0);
    if (dock.shown && !dockSeeking) {
      const pct = isFinite(d) && d > 0 ? el.currentTime / d : 0;
      dockSeek.value = String(Math.round(pct * 1000));
      dockSeek.style.setProperty('--pct', pct * 100 + '%');
      $('#dock-cur').textContent = fmtTime(el.currentTime);
      $('#dock-dur').textContent = $('#t-dur').textContent;
    }
  }

  // ---- admin: docked mini player while the main player is scrolled out of view
  const dock = { el: $('#dock'), shown: false, offscreen: false };
  const dockSeek = $('#dock-seek');
  let dockSeeking = false;
  function updateDock() {
    const show = state.admin && dock.offscreen;
    if (show === dock.shown) return;
    dock.shown = show;
    if (show) { dock.el.hidden = false; requestAnimationFrame(() => dock.el.classList.add('show')); }
    else { dock.el.classList.remove('show'); setTimeout(() => { if (!dock.shown) dock.el.hidden = true; }, 220); }
    document.body.classList.toggle('docked', show);
  }
  new IntersectionObserver(([e]) => {
    // only once the player has gone off the top (not when it is below the fold)
    dock.offscreen = !e.isIntersecting && e.boundingClientRect.top < 0;
    updateDock();
  }, { threshold: 0 }).observe($('.player'));
  dockSeek.addEventListener('input', () => {
    dockSeeking = true;
    const d = activeEl().duration;
    dockSeek.style.setProperty('--pct', dockSeek.value / 10 + '%');
    if (isFinite(d)) $('#dock-cur').textContent = fmtTime(dockSeek.value / 1000 * d);
  });
  dockSeek.addEventListener('change', () => {
    const el = activeEl();
    if (isFinite(el.duration)) el.currentTime = dockSeek.value / 1000 * el.duration;
    dockSeeking = false;
  });

  seek.addEventListener('input', () => {
    seeking = true;
    const d = activeEl().duration;
    seek.style.setProperty('--pct', seek.value / 10 + '%');
    if (isFinite(d)) $('#t-cur').textContent = fmtTime(seek.value / 1000 * d);
  });
  seek.addEventListener('change', () => {
    const el = activeEl();
    if (isFinite(el.duration)) el.currentTime = seek.value / 1000 * el.duration;
    seeking = false;
  });

  const vol = $('#volume'), dockVol = $('#dock-volume');
  // the player and the docked bar share one volume
  const setVolUI = () => { dockVol.value = vol.value; [vol, dockVol].forEach((v) => v.style.setProperty('--pct', vol.value + '%')); };
  [vol, dockVol].forEach((v) => v.addEventListener('input', () => {
    vol.value = v.value;
    engine.setVolume(vol.value / 100); setVolUI();
    try { localStorage.setItem('mixhog-vol', vol.value); } catch (e) { /* ignore */ }
  }));
  try { const v = localStorage.getItem('mixhog-vol'); if (v !== null) { vol.value = v; engine.volume = v / 100; } } catch (e) { /* ignore */ }
  setVolUI();

  $('#play-btn').addEventListener('click', toggle);
  $('#dock-play').addEventListener('click', toggle);
  $('#dock-next').addEventListener('click', () => next());
  $('#dock-prev').addEventListener('click', () => prev());
  $('#dock-top').addEventListener('click', () => $('.player').scrollIntoView({ behavior: 'smooth', block: 'start' }));
  $('#next-btn').addEventListener('click', next);
  $('#prev-btn').addEventListener('click', prev);
  [...decks, elRef].forEach((el) => { el.addEventListener('play', updatePlayState); el.addEventListener('pause', updatePlayState); });
  decks.forEach((d) => {
    d.addEventListener('ended', (e) => {
      if (e.target !== trk()) return; // a deck that already handed over (gapless)
      if (state.current < state.tracks.length - 1) loadTrack(state.current + 1, true); else updatePlayState();
    });
    d.addEventListener('error', (e) => { if (e.target === trk() && trk().getAttribute('src')) toast('Could not load this track', true); });
  });

  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, button, dialog')) return;
    if (e.code === 'Space') { e.preventDefault(); toggle(); }
    else if (e.code === 'ArrowRight' && e.shiftKey) next();
    else if (e.code === 'ArrowLeft' && e.shiftKey) prev();
  });

  if ('mediaSession' in navigator) {
    const ms = navigator.mediaSession;
    ms.setActionHandler('play', play);
    ms.setActionHandler('pause', pause);
    ms.setActionHandler('nexttrack', next);
    ms.setActionHandler('previoustrack', prev);
    try { ms.setActionHandler('seekto', (d) => { activeEl().currentTime = d.seekTime; }); } catch (e) { /* unsupported */ }
  }

  // ======================================================================= render public
  const ICON_DL = '<svg viewBox="0 0 24 24"><path d="M11 4h2v9.2l3.3-3.3 1.4 1.4L12 17l-5.7-5.7 1.4-1.4 3.3 3.3zM5 19h14v2H5z"/></svg>';

  // ======================================================================= waveform seek bar
  const waveCanvas = $('#wave');
  let waveDirty = true, wavePct = -1;
  function drawWave() {
    const el = activeEl();
    const d = el.duration;
    const pct = seeking ? seek.value / 1000 : (isFinite(d) && d > 0 ? el.currentTime / d : 0);
    const { w, h: H, dpr } = fitCanvas(waveCanvas);
    const sizeKey = w + 'x' + H;
    if (!waveDirty && Math.abs(pct - wavePct) < 0.0005 && waveCanvas._size === sizeKey) return;
    waveDirty = false; wavePct = pct; waveCanvas._size = sizeKey;
    const g = waveCanvas.getContext('2d');
    g.clearRect(0, 0, w, H);
    const t = state.ab === 'track' ? state.tracks[state.current] : null;
    const peaks = t && Array.isArray(t.waveform) ? t.waveform : null;
    const px = pct * w;
    if (!peaks) {
      const yy = H / 2 - 2 * dpr;
      g.fillStyle = COLORS['line-2']; g.fillRect(0, yy, w, 4 * dpr);
      g.fillStyle = COLORS.teal; g.fillRect(0, yy, px, 4 * dpr);
    } else {
      const bar = 2 * dpr, gap = 1 * dpr, n = Math.floor(w / (bar + gap));
      for (let i = 0; i < n; i++) {
        const a = Math.floor(i * peaks.length / n), b = Math.max(a + 1, Math.floor((i + 1) * peaks.length / n));
        let m = 0;
        for (let k = a; k < b; k++) if (peaks[k] > m) m = peaks[k];
        const hh = Math.max(2 * dpr, (m / 255) * (H - 2 * dpr));
        const x = i * (bar + gap);
        g.fillStyle = x + bar / 2 <= px ? COLORS.teal : COLORS['line-2'];
        g.fillRect(x, (H - hh) / 2, bar, hh);
      }
    }
    g.fillStyle = COLORS.text;
    g.fillRect(Math.min(w - 2 * dpr, Math.max(0, px - dpr)), 0, 2 * dpr, H);
  }

  // ~1000-point loudness outline (RMS per slice, normalised) from a decoded buffer
  function computePeaks(ab, n = 1000) {
    const L = ab.getChannelData(0), R = ab.numberOfChannels > 1 ? ab.getChannelData(1) : L;
    const len = L.length, out = new Array(n).fill(0);
    let mx = 0;
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * len / n), b = Math.floor((i + 1) * len / n);
      let s = 0;
      for (let k = a; k < b; k += 4) s += L[k] * L[k] + R[k] * R[k];
      out[i] = Math.sqrt(s / Math.max(1, (b - a) / 4) / 2);
      if (out[i] > mx) mx = out[i];
    }
    return out.map((v) => Math.round(255 * Math.pow(mx > 0 ? v / mx : 0, 0.8)));
  }

  async function peaksFromBlob(blob) {
    try {
      const ab = await engine.decodeCtx().decodeAudioData(await blob.arrayBuffer());
      return JSON.stringify(computePeaks(ab));
    } catch (e) { return null; }
  }

  // Admin: backfill waveforms for tracks uploaded before this feature existed
  let backfilling = false;
  async function backfillWaveforms() {
    if (backfilling) return;
    backfilling = true;
    try {
      for (const t of state.tracks.filter((x) => !x.waveform && x.url)) {
        const res = await fetch(t.url, { credentials: 'same-origin' });
        if (!res.ok) continue;
        const wf = await peaksFromBlob(await res.blob());
        if (!wf) continue;
        try {
          const d = await post('api/admin.php', { action: 'save_waveform', id: t.id, version: t.version, waveform: wf });
          setTracks(d.tracks);
        } catch (e) { warnMigration(e); break; }
      }
    } finally { backfilling = false; }
  }

  // ======================================================================= lyrics
  function renderLyrics() {
    const t = state.ab === 'track' ? state.tracks[state.current] : null;
    const btn = $('#lyrics-btn'), box = $('#lyrics');
    const has = !!(t && t.lyrics);
    btn.hidden = !has;
    if (!has) { box.hidden = true; btn.setAttribute('aria-expanded', 'false'); return; }
    box.textContent = t.lyrics;
  }
  $('#lyrics-btn').addEventListener('click', () => {
    const box = $('#lyrics'), open = box.hidden;
    box.hidden = !open;
    $('#lyrics-btn').setAttribute('aria-expanded', String(open));
    $('#lyrics-btn').classList.toggle('on', open);
  });

  function renderHeader() {
    const s = state.settings;
    $('#artist-name').textContent = s.artist;
    $('#album-title').textContent = s.album_title;
    const appName = document.body.dataset.site === 'album' ? 'Jambi' : 'MixHog';
    document.title = s.artist ? `${s.artist} - ${s.album_title}` : (s.album_title || appName);
    const total = state.tracks.reduce((a, t) => a + (t.duration || 0), 0);
    $('#album-sub').textContent = state.tracks.length
      ? `${state.tracks.length} track${state.tracks.length === 1 ? '' : 's'}${total ? ' · ' + fmtTime(total) : ''}`
      : '\u00a0';
    const cover = $('#cover');
    if (s.cover) { if (cover.getAttribute('src') !== s.cover) cover.src = s.cover; cover.alt = `${s.album_title} cover`; cover.hidden = false; }
    else { cover.hidden = true; cover.removeAttribute('src'); }
  }

  function renderTrackList() {
    const ol = $('#track-list');
    ol.innerHTML = '';
    if (!state.tracks.length) { ol.append(h('p', { class: 'empty', text: 'No tracks yet.' })); return; }
    state.tracks.forEach((t, i) => {
      const li = h('li', {
        class: 'track' + (i === state.current ? ' active' : ''), 'data-i': i, tabindex: 0, role: 'button',
        onclick: () => (i === state.current && state.ab === 'track' ? toggle() : loadTrack(i, true)),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } },
      },
      h('span', { class: 't-eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
      h('span', { class: 't-name', text: trackLabel(i) }),
      !t.url && t.device ? h('span', { class: 't-missing', title: NOT_HERE, text: 'not in this browser' }) : null,
      showBounce(t) ? h('span', { class: 't-bounce mono', title: 'Bounce number (from the file name). Only you see it.', text: 'bounce ' + t.bounce }) : null,
      h('span', { class: 't-dur mono', text: t.duration ? fmtTime(t.duration) : '' }),
      (state.settings.allow_downloads || state.admin) && (t.url || !t.device) ? h('a', {
        class: 'icon-btn t-dl', href: state.local || t.device ? t.url : `api/download.php?id=${t.id}`, download: state.local || t.device ? (t.file || t.title) : null, title: 'Download', 'aria-label': `Download ${t.title}`,
        html: ICON_DL, onclick: (e) => e.stopPropagation(),
      }) : null);
      ol.append(li);
    });
    updatePlayState();
    updateCollapse();
  }

  // Owners can collapse the track list to the playing track (remembered per browser), so the
  // live EQ and the tools below aren't a long scroll apart. Listeners always see the full list.
  let listCollapsed = false;
  try { listCollapsed = localStorage.getItem('mixhog-list-collapsed') === '1'; } catch (e) { /* storage blocked */ }
  function updateCollapse() {
    const btn = $('#tl-toggle'), n = state.tracks.length;
    const usable = state.admin && n > 1;
    $('.tracklist').classList.toggle('collapsed', usable && listCollapsed);
    btn.hidden = !usable;
    btn.textContent = listCollapsed ? `Show all ${n} tracks` : 'Collapse list';
    btn.setAttribute('aria-expanded', String(!listCollapsed));
  }
  $('#tl-toggle').addEventListener('click', () => {
    listCollapsed = !listCollapsed;
    try { localStorage.setItem('mixhog-list-collapsed', listCollapsed ? '1' : '0'); } catch (e) { /* ignore */ }
    updateCollapse();
  });

  // ======================================================================= offline analysis
  let worker = null, workerSeq = 0;
  const workerJobs = new Map();
  function getWorker() {
    if (!worker) {
      worker = new Worker('assets/js/analysis-worker.js' + ASSET_V);
      worker.onmessage = (e) => {
        const job = workerJobs.get(e.data.id);
        if (!job) return;
        if (e.data.progress != null) job.onProgress && job.onProgress(e.data.progress);
        else { workerJobs.delete(e.data.id); e.data.error ? job.reject(new Error(e.data.error)) : job.resolve(e.data.result); }
      };
      worker.onerror = (e) => { workerJobs.forEach((j) => j.reject(new Error(e.message || 'Worker failed'))); workerJobs.clear(); worker = null; };
    }
    return worker;
  }

  // Run any job on the analysis worker. payload must include `type`.
  function runWorkerJob(payload, transfer, onProgress) {
    const id = ++workerSeq;
    return new Promise((resolve, reject) => {
      workerJobs.set(id, { resolve, reject, onProgress });
      getWorker().postMessage({ ...payload, id }, transfer || []);
    });
  }

  async function analyseArrayBuffer(buf, onProgress) {
    const ab = await engine.decodeCtx().decodeAudioData(buf);
    const channels = [];
    for (let c = 0; c < Math.min(2, ab.numberOfChannels); c++) channels.push(ab.getChannelData(c).slice());
    const id = ++workerSeq;
    return new Promise((resolve, reject) => {
      workerJobs.set(id, { resolve, reject, onProgress });
      getWorker().postMessage({ id, sampleRate: ab.sampleRate, channels }, channels.map((c) => c.buffer));
    });
  }

  const pending = new Map();
  function analyseTrack(t, onProgress) {
    if (!t.url) return Promise.reject(new Error(NOT_HERE));
    const key = 'track:' + t.url;
    if (state.analysis.has(key)) return Promise.resolve(state.analysis.get(key));
    if (pending.has(key)) return pending.get(key);
    const p = (async () => {
      const r = await fetch(t.url, { credentials: 'same-origin' });
      if (!r.ok) throw new Error(`Download failed (${r.status})`);
      onProgress && onProgress(0.02);
      const res = await analyseArrayBuffer(await r.arrayBuffer(), (x) => onProgress && onProgress(0.05 + 0.95 * x));
      state.analysis.set(key, res);
      return res;
    })().finally(() => pending.delete(key));
    pending.set(key, p);
    return p;
  }

  const reportIsCurrent = () => state.tracks[state.current] && state.reportKey === 'track:' + state.tracks[state.current].url;

  // ---- saved analyses (database)
  const saved = new Map(); // track_id -> [{version, summary, created}] sorted by version
  let savedLoaded = false, migrationWarned = false;
  async function loadSaved() {
    try {
      const d = await getJSON(`api/admin.php?action=analyses&project=${state.projectId}`);
      saved.clear();
      d.analyses.forEach((a) => { if (!saved.has(a.track_id)) saved.set(a.track_id, []); saved.get(a.track_id).push(a); });
      savedLoaded = true;
    } catch (e) { warnMigration(e); }
    return saved;
  }
  function warnMigration(e) {
    if (migrationWarned) return;
    migrationWarned = true;
    toast('Saved analyses unavailable. Did you run migrations/002_features.sql? (' + e.message + ')', true);
  }
  async function saveAnalysis(t, r) {
    const summary = { ...summarize(r), bounce: hasBounce(t) ? t.bounce : null };
    try {
      await post('api/admin.php', { action: 'save_analysis', id: t.id, version: t.version, summary: JSON.stringify(summary) });
      const list = saved.get(t.id) || [];
      const i = list.findIndex((a) => a.version === t.version);
      const rec = { track_id: t.id, version: t.version, summary, created: new Date().toISOString().slice(0, 19).replace('T', ' ') };
      if (i >= 0) list[i] = rec; else list.push(rec);
      list.sort((a, b) => a.version - b.version);
      saved.set(t.id, list);
      ping('analysis');
      document.dispatchEvent(new CustomEvent('jambi:saved'));
    } catch (e) { warnMigration(e); }
  }
  const previousSaved = (t) => (saved.get(t.id) || []).filter((a) => a.version < t.version).pop() || null;

  function mainReportOpts(t) {
    return {
      lossy: 'MP3', // bounces are MP3 previews
      media: () => (state.ab === 'track' && reportIsCurrent() ? trk() : null),
      onSeek: (frac) => {
        if (!reportIsCurrent()) return;
        if (state.ab === 'ref') setAB('track');
        const r = state.analysis.get('track:' + t.url);
        trk().currentTime = frac * r.duration;
        if (trk().paused) play();
      },
      prev: previousSaved(t),
    };
  }

  function refReportOpts(ref, rr) {
    return {
      lossy: (ref.format || 'mp3') === 'mp3' ? 'MP3' : '',
      media: () => (state.ab === 'ref' && state.reportKey === 'ref:' + ref.id ? elRef : null),
      onSeek: (frac) => {
        if (String(state.refLoadedId) !== String(ref.id)) return;
        if (state.ab !== 'ref') setAB('ref', false);
        elRef.currentTime = frac * rr.duration;
        if (elRef.paused) play();
      },
      note: `Reference track (${(ref.format || 'mp3').toUpperCase()}). Findings use the same target curve as your mixes.`,
    };
  }

  function setReportSrc(v) {
    state.reportSrc = v;
    $$('#report-src button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    renderReportFor();
  }

  function renderReportFor() {
    const ref = state.refs.find((r) => String(r.id) === String(state.refLoadedId || state.refId));
    const rr = ref && state.analysis.get('ref:' + ref.id);
    $('#report-src button[data-v=ref]').disabled = !ref;
    $('#report-cmp').hidden = !ref;
    if (state.reportSrc === 'ref' && !ref) {
      state.reportSrc = 'mix';
      $$('#report-src button').forEach((b) => b.classList.toggle('on', b.dataset.v === 'mix'));
    }
    $('#analyse-btn').hidden = state.reportSrc === 'ref';
    if (state.reportSrc === 'ref') {
      const key = 'ref:' + ref.id;
      if (!rr) {
        state.reportKey = null;
        $('#report').innerHTML = ''; $('#report-for').textContent = `Ref: ${ref.title} · analysing…`;
      } else if (state.reportKey !== key) {
        state.reportKey = key;
        $('#report-for').textContent = `Ref: ${ref.title} · ${(ref.format || 'mp3').toUpperCase()}`;
        renderReport(rr, $('#report'), refReportOpts(ref, rr));
      }
      return;
    }
    const t = state.tracks[state.current];
    const btn = $('#analyse-btn');
    if (!t) { btn.disabled = true; $('#report').innerHTML = ''; $('#report-for').textContent = ''; return; }
    btn.disabled = false;
    btn.textContent = `Analyse “${t.title}”`;
    const key = 'track:' + t.url;
    if (state.analysis.has(key)) {
      if (state.reportKey !== key) {
        state.reportKey = key;
        $('#report-for').textContent = trackLabel(state.current) + ' · ' + verLabel(t);
        renderReport(state.analysis.get(key), $('#report'), mainReportOpts(t));
      }
    } else {
      if (state.reportKey !== null) {
        state.reportKey = null;
        $('#report').innerHTML = ''; $('#report-for').textContent = '';
      }
      // no report for this track yet: make it now (MP3 bounces take a few seconds)
      if (t.url && state.tab === 'analysis' && !autoFailed.has(key)) runAnalysis({ auto: true });
    }
  }
  const autoFailed = new Set();   // tracks whose automatic analysis failed (don't retry in a loop)

  let analysing = null;
  async function runAnalysis(opt) {
    const auto = !!(opt && opt.auto);
    const t = state.tracks[state.current];
    if (!t) return;
    if (analysing === t.url) return;                 // already on it
    if (!auto && state.reportSrc !== 'mix') setReportSrc('mix');
    analysing = t.url;
    const btn = $('#analyse-btn'), st = $('#analyse-status'), pr = $('#analyse-progress');
    btn.disabled = true; pr.hidden = false; st.textContent = `Analysing “${t.title}”…`;
    const started = performance.now();
    try {
      const r = await analyseTrack(t, (p) => { if (analysing === t.url) pr.firstElementChild.style.width = (p * 100).toFixed(0) + '%'; });
      if (!savedLoaded) await loadSaved();
      if (!(saved.get(t.id) || []).some((a) => a.version === t.version)) await saveAnalysis(t, r);
      if (state.tracks[state.current] !== t || state.reportSrc !== 'mix') { st.textContent = ''; return; }   // moved on meanwhile
      state.reportKey = 'track:' + t.url;
      $('#report-for').textContent = trackLabel(state.tracks.indexOf(t)) + ' · ' + verLabel(t);
      renderReport(r, $('#report'), mainReportOpts(t));
      st.textContent = `Done in ${((performance.now() - started) / 1000).toFixed(1)} s · saved`;
      applyRefGain();
    } catch (e) {
      st.textContent = '';
      if (auto) autoFailed.add('track:' + t.url);
      toast('Analysis failed: ' + e.message, true);
    } finally {
      if (analysing === t.url) analysing = null;
      btn.disabled = false; pr.hidden = true; pr.firstElementChild.style.width = '0';
      // the track changed while this one ran: start on the new one
      if (state.admin && state.tracks[state.current] && state.tracks[state.current] !== t) renderReportFor();
    }
  }
  const jumpToReport = () => $('#report-card').scrollIntoView({ behavior: 'smooth', block: 'start' });

  // ======================================================================= reference A/B
  const refBlobs = new Map(); // refId -> objectURL
  // refs are fetched whole (ref.php has no range support) and played from a blob URL
  async function refBlobUrl(ref) {
    const id = String(ref.id);
    let url = refBlobs.get(id);
    if (!url) {
      if (!ref.url) throw new Error('This reference\'s audio is in another browser. Add the file here in References.');
      const res = await fetch(ref.url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      url = URL.createObjectURL(new Blob([await res.arrayBuffer()], { type: ref.mime || 'audio/mpeg' }));
      refBlobs.set(id, url);
    }
    return url;
  }
  const refPending = new Map();
  function analyseRef(ref, onProgress) {
    const key = 'ref:' + ref.id;
    if (state.analysis.has(key)) return Promise.resolve(state.analysis.get(key));
    if (refPending.has(key)) return refPending.get(key);
    const p = (async () => {
      const url = await refBlobUrl(ref);
      onProgress && onProgress(0.05);
      const res = await analyseArrayBuffer(await (await fetch(url)).arrayBuffer(), (x) => onProgress && onProgress(0.05 + 0.95 * x));
      state.analysis.set(key, res);
      return res;
    })().finally(() => refPending.delete(key));
    refPending.set(key, p);
    return p;
  }

  async function loadRef(id) {
    state.refId = id;
    const status = $('#ref-status');
    if (!id) { if (state.ab === 'ref') setAB('track'); state.refLoadedId = ''; elRef.removeAttribute('src'); status.textContent = 'No reference selected.'; refreshTargetSelect(); renderReportFor(); return; }
    const ref = state.refs.find((r) => String(r.id) === String(id));
    if (!ref) return;
    status.textContent = `Loading “${ref.title}”…`;
    try {
      const url = await refBlobUrl(ref);
      if (state.refId !== id) return;
      elRef.src = url;
      state.refLoadedId = id;
      renderReportFor();
      if (!state.analysis.has('ref:' + id)) status.textContent = `Analysing “${ref.title}”…`;
      await analyseRef(ref);
      if (state.refId !== id) return;
      refreshTargetSelect();
      renderReportFor();
      maybeAutoMatch();
      applyRefGain();
    } catch (e) {
      status.textContent = 'Could not load reference: ' + e.message;
    }
  }

  function maybeAutoMatch() {
    // loudness match needs the current mix's integrated loudness too
    const t = state.tracks[state.current];
    if (!state.refLoadedId || !t || !$('#loud-match').checked) return;
    if (!state.analysis.has('track:' + t.url)) {
      $('#ref-status').textContent = 'Measuring your mix for loudness matching…';
      analyseTrack(t).then(() => { applyRefGain(); if (state.tracks[state.current] === t) renderReportFor(); }).catch(() => applyRefGain());
    }
  }

  function applyRefGain() {
    const status = $('#ref-status');
    const ref = state.refs.find((r) => String(r.id) === String(state.refLoadedId));
    if (!ref) return;
    const rr = state.analysis.get('ref:' + state.refLoadedId);
    const t = state.tracks[state.current];
    const tr = t && state.analysis.get('track:' + t.url);
    if ($('#loud-match').checked && rr && tr && isFinite(rr.integratedLufs) && isFinite(tr.integratedLufs)) {
      const diff = rr.integratedLufs - tr.integratedLufs;
      engine.setRefGain(Math.pow(10, -diff / 20));
      status.textContent = `“${ref.title}” is ${fmt(rr.integratedLufs)} LUFS vs your mix at ${fmt(tr.integratedLufs)} LUFS. The ref is turned ${diff > 0 ? 'down' : 'up'} ${fmt(Math.abs(diff))} dB to match.`;
    } else {
      engine.setRefGain(1);
      status.textContent = rr ? `“${ref.title}” loaded (${fmt(rr.integratedLufs)} LUFS). ${$('#loud-match').checked ? 'Play or analyse your mix to loudness-match.' : 'Loudness matching off.'}` : `“${ref.title}” loaded.`;
    }
  }

  function setAB(v, autoplay = true) {
    if (v === 'ref' && !state.refLoadedId) { toast('Choose a reference track first'); return; }
    if (v === state.ab) return;
    const from = activeEl();
    const wasPlaying = !from.paused;
    from.pause();
    state.ab = v;
    $$('#ab-switch button').forEach((b) => b.classList.toggle('on', b.dataset.v === v));
    meters.reset(); resetLive();
    updateNow(); updatePlayState();
    if (state.matchZone) updateBandMatch();
    if (wasPlaying && autoplay) play();
  }

  function updateLoudHint() {
    const el = $('#loud-hint');
    if (!el) return;
    const g = J.genre(J.isGenre(state.target) ? state.target : (state.lastGenre || 'altrock'));
    const n = (v) => String(v).replace('-', '−');
    el.textContent = `${g.name} masters usually land at ${n(g.lufs[0])} to ${n(g.lufs[1])} LUFS integrated. Spotify plays everything at −14.`;
  }

  function refreshTargetSelect() {
    const sel = $('#target-select');
    const cur = state.target;
    sel.innerHTML = '';
    J.GENRE_GROUPS.forEach((g) => sel.append(h('optgroup', { label: g }, J.GENRES.filter((x) => x.group === g).map((x) => h('option', { value: x.id, text: x.name })))));
    if (state.refs.length) sel.append(h('optgroup', { label: 'References' }, state.refs.map((r) => h('option', { value: String(r.id), text: 'Ref: ' + r.title }))));
    sel.value = J.isGenre(cur) || state.refs.some((r) => String(r.id) === cur) ? cur : 'altrock';
    state.target = sel.value;
    if (J.isGenre(state.target)) state.lastGenre = state.target;
    const alb = $('#album-target');
    alb.innerHTML = sel.innerHTML;
    alb.value = sel.value;
    updateLoudHint();
  }

  // ======================================================================= admin UI
  function segControl(id, onPick) {
    const root = $('#' + id);
    root.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      $$('button', root).forEach((x) => x.classList.toggle('on', x === b));
      onPick(b.dataset.v);
    });
  }

  // ---- band match preview: hear a band (or everything) pulled onto the target curve
  function updateBandMatch() {
    const hint = $('#match-hint');
    const zone = state.matchZone;
    if (!zone) { engine.setMatch(null); hint.hidden = true; return; }
    hint.hidden = false;
    if (state.ab === 'ref') { engine.setMatch(null); hint.textContent = 'Match is off while you listen to the reference.'; return; }
    const T = targetCurve();
    if (!J.isGenre(state.target) && !T.ref) { engine.setMatch(null); hint.textContent = 'The reference is still being analysed…'; return; }
    const t = state.tracks[state.current];
    const full = t && t.url && state.analysis.get('track:' + t.url);
    const meas = full ? full.bands.map((b) => b.total) : Lv.longTermDb(5);
    if (!meas) { engine.setMatch(null); hint.textContent = 'Listening… play a few seconds of the song and the match starts.'; return; }
    const m = J.matchEq(meas, T, zone);
    engine.setMatch(m);
    const name = zone.length === J.ZONES.length ? 'Every band' : zone.map((id) => J.ZONES.find((z) => z.id === id).name).join(' + ');
    hint.textContent = `${name} → ${T.label === 'reference' ? 'the reference' : T.label}: ${J.matchText(m)}. From ${full ? 'the full-track report' : 'what has played so far'}.`;
  }
  // Match band buttons: each band toggles, All picks every band, Off clears
  const matchSet = new Set();
  function selectMatch(v) {
    if (!v) matchSet.clear();
    else if (v === 'all') { if (matchSet.size === J.ZONES.length) matchSet.clear(); else J.ZONES.forEach((z) => matchSet.add(z.id)); }
    else if (matchSet.has(v)) matchSet.delete(v); else matchSet.add(v);
    state.matchZone = matchSet.size ? J.ZONES.filter((z) => matchSet.has(z.id)).map((z) => z.id) : null;
    const all = matchSet.size === J.ZONES.length;
    $$('#match-band button').forEach((x) => x.classList.toggle('on', x.dataset.v === '' ? !matchSet.size : x.dataset.v === 'all' ? all : !all && matchSet.has(x.dataset.v)));
    if (state.matchZone && engine.ctx == null) engine.ensure();
    updateBandMatch();
  }

  // Solo an arbitrary frequency range (used by stems "listen in band")
  const soloSet = new Set();
  function soloRange(lo, hi) {
    soloSet.clear();
    $$('#solo-band button').forEach((x) => x.classList.toggle('on', !lo && x.dataset.v === ''));
    engine.setSolo(lo ? [{ lo, hi }] : null);
  }
  function applySolo() {
    $$('#solo-band button').forEach((x) => x.classList.toggle('on', x.dataset.v === '' ? !soloSet.size : soloSet.has(x.dataset.v)));
    engine.setSolo(J.soloRuns([...soloSet]));
  }
  // just this band ('' = off): the report's Solo buttons
  function selectSolo(idv) { soloSet.clear(); if (idv) soloSet.add(idv); applySolo(); }
  // the Solo band buttons: each band toggles, Off clears
  function toggleSolo(idv) {
    if (!idv) soloSet.clear(); else if (soloSet.has(idv)) soloSet.delete(idv); else soloSet.add(idv);
    applySolo();
  }

  function initAdminControls() {
    const solo = $('#solo-band');
    J.SOLO_BANDS.forEach((b) => solo.append(h('button', { 'data-v': b.id, text: b.label, title: `${b.lo}–${b.hi} Hz` })));
    solo.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) toggleSolo(b.dataset.v); });
    const mb = $('#match-band');
    J.ZONES.forEach((z) => mb.append(h('button', { 'data-v': z.id, text: z.name, title: `Pull ${z.lo}–${Math.min(z.hi, 20000)} Hz onto the target` })));
    mb.append(h('button', { 'data-v': 'all', text: 'All', title: 'Pull the whole spectrum onto the target' }));
    mb.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) selectMatch(b.dataset.v); });
    segControl('listen-mode', (v) => { engine.listen = v; engine.setListen(v); });
    segControl('eq-view', (v) => { state.eqView = v; Lv.clearPeaks(); });
    $('#ab-switch').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setAB(b.dataset.v); });
    $('#show-target').addEventListener('change', (e) => { state.showTarget = e.target.checked; });
    $('#target-select').addEventListener('change', async (e) => {
      state.target = e.target.value;
      $('#album-target').value = state.target;
      if (J.isGenre(state.target)) try { localStorage.setItem('mixhog-target', state.target); } catch (err) {}
      if (J.isGenre(state.target)) state.lastGenre = state.target;
      updateLoudHint();
      if (!J.isGenre(state.target) && !state.analysis.has('ref:' + state.target)) {
        toast('Analysing reference…');
        await loadRef(state.target);
        $('#ref-select').value = state.target;
      }
      state.reportKey = null; renderReportFor();
      if (state.matchZone) updateBandMatch();
      document.dispatchEvent(new CustomEvent('jambi:target'));
    });
    $('#ref-select').addEventListener('change', (e) => loadRef(e.target.value));
    $('#loud-match').addEventListener('change', () => { maybeAutoMatch(); applyRefGain(); });
    $('#meter-reset').addEventListener('click', () => { meters.reset(); resetLive(); });
    $('#analyse-btn').addEventListener('click', () => runAnalysis());
    $('#jump-report').addEventListener('click', jumpToReport);
    // the Album tab's own target picker drives the main one
    $('#album-target').addEventListener('change', (e) => {
      const main = $('#target-select');
      main.value = e.target.value;
      main.dispatchEvent(new Event('change'));
    });
    $('#admin-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      state.tab = b.dataset.tab;
      $$('#admin-tabs button').forEach((x) => x.classList.toggle('on', x === b));
      $$('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== state.tab; });
      if (state.tab === 'analysis') renderReportFor();
      requestAnimationFrame(() => chartDraws.forEach((fn) => fn()));
      document.dispatchEvent(new CustomEvent('jambi:tab', { detail: state.tab }));
      if (state.tab === 'album') ping('album_view');
      else if (state.tab === 'compare') ping('compare');
    });

    // report source + compare with reference
    $('#report-src').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !b.disabled) setReportSrc(b.dataset.v); });
    $('#report-cmp').addEventListener('click', () => {
      const ref = state.refs.find((r) => String(r.id) === String(state.refLoadedId || state.refId));
      if (ref) compareWithRef(ref);
    });

    // add track(s). One file: the title/bounce fields. Several: a preview list, then upload all.
    const addForm = $('#add-form');
    const normTitle = (x) => String(x || '').trim().toLowerCase().replace(/\s+/g, ' ');
    let batch = [];

    function resetAdd() {
      addForm.reset(); batch = [];
      $('#add-file-label').textContent = 'Choose MP3, WAV or FLAC…';
      $('#bulk').hidden = true; $('#bulk-list').innerHTML = '';
      $$('.single-only', addForm).forEach((x) => { x.hidden = false; });
      addForm.title.required = true;
    }

    function pickFiles(files) {
      files = files.filter((f) => /\.(mp3|wav|flac)$/i.test(f.name));
      if (!files.length) { toast('Choose MP3, WAV or FLAC files', true); return; }
      if (files.length === 1) {
        resetAdd();
        const f = files[0], p = parseUploadName(f.name, state.settings.artist);
        batch = [{ file: f, ...p }];
        $('#add-file-label').textContent = f.name;
        if (p.title) addForm.title.value = p.title;
        addForm.bounce.value = p.bounce != null ? String(p.bounce) : '';
        return;
      }
      // several files: sort by track number, then name
      batch = files.map((f) => ({ file: f, ...parseUploadName(f.name, state.settings.artist) }))
        .sort((a, b) => (a.num ?? 1e9) - (b.num ?? 1e9) || a.file.name.localeCompare(b.file.name, undefined, { numeric: true }));
      // same song twice in the batch (two bounces): keep the highest bounce, skip the rest
      const best = new Map();
      batch.forEach((it) => { const k = normTitle(it.title), cur = best.get(k); if (!cur || (it.bounce ?? -1) > (cur.bounce ?? -1)) best.set(k, it); });
      batch.forEach((it) => {
        const existing = state.tracks.find((t) => normTitle(t.title) === normTitle(it.title));
        it.action = best.get(normTitle(it.title)) !== it ? 'skip' : existing ? 'replace:' + existing.id : 'new';
      });
      $('#add-file-label').textContent = `${files.length} files`;
      $$('.single-only', addForm).forEach((x) => { x.hidden = true; });
      addForm.title.required = false;
      renderBatch();
    }

    function renderBatch() {
      const ul = $('#bulk-list');
      ul.innerHTML = '';
      batch.forEach((it) => {
        const title = h('input', { class: 'text-in', value: it.title, maxlength: 200, 'aria-label': 'Title' });
        const bounce = h('input', { class: 'text-in mono bounce-in', value: it.bounce ?? '', inputmode: 'numeric', maxlength: 6, placeholder: '–', 'aria-label': 'Bounce' });
        const num = h('input', { class: 'text-in mono bounce-in', value: it.num ?? '', inputmode: 'numeric', maxlength: 3, placeholder: '–', 'aria-label': 'Track number', title: 'Position in the running order (from the “1.” at the start of the file name)' });
        const act = h('select', { class: 'text-in', 'aria-label': 'Action' },
          h('option', { value: 'new', text: 'Add as new track' }),
          state.tracks.map((t, i) => h('option', { value: 'replace:' + t.id, text: `Replace ${i + 1}. ${t.title}` })),
          h('option', { value: 'skip', text: 'Skip' }));
        act.value = it.action;
        title.addEventListener('input', () => {
          it.title = title.value.trim();
          if (it.action === 'skip') return;
          const ex = state.tracks.find((t) => normTitle(t.title) === normTitle(it.title));
          it.action = ex ? 'replace:' + ex.id : 'new'; act.value = it.action;
        });
        bounce.addEventListener('change', () => { const v = bounce.value.trim(); it.bounce = /^\d{1,6}$/.test(v) ? Number(v) : null; bounce.value = it.bounce ?? ''; });
        num.addEventListener('change', () => { const v = num.value.trim(); it.num = /^\d{1,3}$/.test(v) && Number(v) > 0 ? Number(v) : null; num.value = it.num ?? ''; });
        act.addEventListener('change', () => { it.action = act.value; li.classList.toggle('dim', it.action === 'skip'); });
        it.status = h('span', { class: 'meta mono', text: '' });
        const li = h('li', { class: it.action === 'skip' ? 'dim' : '' },
          h('div', { class: 'bulk-file mono', text: it.file.name }),
          h('div', { class: 'bulk-row' },
            h('label', { class: 'bounce-field', title: 'Track number' }, '#', num),
            title,
            h('label', { class: 'bounce-field' }, 'Bounce', bounce),
            act),
          it.status);
        ul.append(li);
      });
      const n = batch.filter((it) => it.action !== 'skip').length;
      addForm.querySelector('button[type=submit]').textContent = `${(state.local || state.deviceAudio) ? 'Add' : 'Upload'} ${n} track${n === 1 ? '' : 's'}`;
      $('#bulk').hidden = false;
    }

    // Put numbered tracks at their number; everything else keeps its relative order in the gaps.
    function orderByNumbers(tracks, pins) {
      const pinned = [...pins.entries()].sort((a, b) => a[1] - b[1]).map(([id, n]) => ({ id, n }));
      const free = tracks.map((t) => t.id).filter((id) => !pins.has(id));
      const out = [];
      for (let pos = 1; out.length < tracks.length; pos++) {
        if (pinned.length && (pinned[0].n <= pos || !free.length)) out.push(pinned.shift().id);
        else out.push(free.shift());
      }
      return out;
    }

    // analyse a just-uploaded bounce from the file in hand (no download) and save the summary
    async function analyseUpload(id, file, status, okText) {
      const t = state.tracks.find((x) => x.id === id);
      if (!t || !t.url) return;
      const key = 'track:' + t.url;
      if (status) status.textContent = okText + ' · analysing…';
      try {
        let job = pending.get(key);
        if (!job && !state.analysis.has(key)) {
          job = analyseArrayBuffer(await file.arrayBuffer()).then((r) => { state.analysis.set(key, r); return r; }).finally(() => pending.delete(key));
          pending.set(key, job);
        }
        const r = job ? await job : state.analysis.get(key);
        if (!savedLoaded) await loadSaved();
        if (!(saved.get(t.id) || []).some((a) => a.version === t.version)) await saveAnalysis(t, r);
        if (status) status.textContent = okText + ' · analysed';
        if (state.tracks[state.current] === t) renderReportFor();
      } catch (e) {
        if (status) status.textContent = okText + ' · analysis failed: ' + e.message;
      }
    }

    async function uploadItem(it, onP) {
      const replaceId = it.action.startsWith('replace:') ? Number(it.action.slice(8)) : null;
      const extra = { bounce: it.bounce != null ? String(it.bounce) : '', duration: await fileDuration(it.file), waveform: await peaksFromBlob(it.file) };
      extra.upload_id = await sendAudio(it.file, 'track', onP, replaceId);
      if (replaceId) {
        const res = await post('api/admin.php', { action: 'replace_file', id: replaceId, ...extra });
        showStorage(res.storage);
        return { tracks: res.tracks, id: replaceId };
      }
      const before = new Set(state.tracks.map((t) => t.id));
      const res = await post('api/admin.php', { action: 'add_track', title: it.title, ...extra });
      showStorage(res.storage);
      const added = res.tracks.find((t) => !before.has(t.id));
      return { tracks: res.tracks, id: added && added.id };
    }

    addForm.file.addEventListener('change', () => pickFiles([...addForm.file.files]));
    const addCard = addForm.closest('.card');
    addCard.addEventListener('dragover', (e) => { e.preventDefault(); addCard.classList.add('over'); });
    addCard.addEventListener('dragleave', (e) => { if (!addCard.contains(e.relatedTarget)) addCard.classList.remove('over'); });
    addCard.addEventListener('drop', (e) => { e.preventDefault(); addCard.classList.remove('over'); pickFiles([...e.dataTransfer.files]); });
    $('#bulk-cancel').addEventListener('click', resetAdd);

    addForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!batch.length) return toast('Choose files first', true);
      if (batch.length === 1) { batch[0].title = addForm.title.value.trim(); const v = addForm.bounce.value.trim(); batch[0].bounce = /^\d{1,6}$/.test(v) ? Number(v) : null; batch[0].action = 'new'; }
      const todo = batch.filter((it) => it.action !== 'skip');
      if (todo.some((it) => it.action === 'new' && !it.title)) return toast('Every new track needs a title', true);
      const btn = addForm.querySelector('button[type=submit]'), pr = $('#add-progress');
      btn.disabled = true; pr.hidden = false;
      const pins = new Map(), analysed = [];
      let done = 0, failed = 0, lastAdded = null;
      for (const [k, it] of todo.entries()) {
        if (it.status) it.status.textContent = (state.local || state.deviceAudio) ? 'Saving…' : 'Uploading…';
        try {
          const r = await uploadItem(it, (t, p) => { pr.firstElementChild.style.width = ((k + p) / todo.length * 100).toFixed(0) + '%'; if (it.status) it.status.textContent = statusText(t, p); });
          setTracks(r.tracks);
          if (r.id && it.num) pins.set(r.id, it.num);
          const okText = it.action === 'new' ? '✓ added' : '✓ replaced';
          if (it.status) it.status.textContent = okText;
          done++;
          if (r.id) { lastAdded = r.id; analysed.push(analyseUpload(r.id, it.file, it.status, okText)); }
        } catch (err) {
          failed++;
          if (it.status) it.status.textContent = '✗ ' + err.message; else toast(err.message, true);
        }
      }
      // running order from the track numbers
      if (pins.size) {
        const ids = orderByNumbers(state.tracks, pins);
        if (ids.some((id, i) => id !== state.tracks[i].id)) {
          try { setTracks((await post('api/admin.php', { action: 'reorder', ids: JSON.stringify(ids) })).tracks); }
          catch (err) { toast(((state.local || state.deviceAudio) ? 'Added' : 'Uploaded') + ', but could not reorder: ' + err.message, true); }
        }
      }
      btn.disabled = false; pr.hidden = true; pr.firstElementChild.style.width = '0';
      if (done) ping('tracks_added', { n: done });
      // one track: open its report in Mix analysis (the analysis may still be finishing)
      if (done === 1 && lastAdded) {
        const i = state.tracks.findIndex((t) => t.id === lastAdded);
        if (i >= 0) {
          if (state.reportSrc !== 'mix') setReportSrc('mix');
          if (i !== state.current) loadTrack(i, false); else renderReportFor();
          $('#admin-tabs button[data-tab=analysis]').click();
          setTimeout(jumpToReport, 300);   // after the tab switch has laid out
        }
      } else if (done > 1) {
        Promise.allSettled(analysed).then(() => toast(`${done} tracks analysed. The Album tab compares them.`));
      }
      if (!failed) {
        toast(todo.length === 1 ? `Added “${todo[0].title}”` : `${done} tracks ${(state.local || state.deviceAudio) ? 'added' : 'uploaded'}${pins.size ? ' and ordered by track number' : ''}`);
        resetAdd();
      } else if (!todo[0].status) {
        // single file: the error was toasted, keep the form as it is so you can retry
      } else {
        toast(`${done} ${(state.local || state.deviceAudio) ? 'added' : 'uploaded'}, ${failed} failed. See the list.`, true);
        batch = batch.filter((it) => it.status && it.status.textContent.startsWith('✗'));
        batch.forEach((it) => { if (it.action.startsWith('replace:') && !state.tracks.some((t) => 'replace:' + t.id === it.action)) it.action = 'new'; });
        if (batch.length) renderBatch(); else resetAdd();
      }
    });

    // add reference
    const refForm = $('#ref-form');
    refForm.file.addEventListener('change', () => {
      const f = refForm.file.files[0];
      $('#ref-file-label').textContent = f?.name || 'Choose MP3, WAV or FLAC…';
      if (f && !refForm.title.value) refForm.title.value = f.name.replace(/\.(mp3|wav|flac)$/i, '');
    });
    refForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const file = refForm.file.files[0];
      if (!file) return toast('Choose an MP3, WAV or FLAC first', true);
      if (!/\.(mp3|wav|flac)$/i.test(file.name)) return toast('References must be .mp3, .wav or .flac', true);
      const btn = refForm.querySelector('button[type=submit]'), pr = $('#ref-progress');
      btn.disabled = true; pr.hidden = false;
      try {
        const upload_id = await sendAudio(file, 'ref', (t, p) => { pr.firstElementChild.style.width = p * 100 + '%'; btn.textContent = statusText(t, p); });
        const res = await post('api/admin.php', { action: 'add_ref', title: refForm.title.value.trim(), upload_id });
        ping('ref_added');
        setRefs(res.refs); showStorage(res.storage);
        refForm.reset(); $('#ref-file-label').textContent = 'Choose MP3, WAV or FLAC…';
        toast('Reference added');
      } catch (err) { toast(err.message, true); } finally { btn.disabled = false; btn.textContent = (state.local || state.deviceAudio) ? 'Add' : 'Upload'; pr.hidden = true; pr.firstElementChild.style.width = '0'; }
    });

    // settings
    const sf = $('#settings-form');
    sf.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const oldDetail = detail();
        const res = await post('api/admin.php', { action: 'save_settings', artist: sf.artist.value.trim(), album_title: sf.album_title.value.trim(), kind: sf.kind.value, // no switches for these since publishing was hidden (2026-12-07): keep what's stored
          allow_downloads: state.settings.allow_downloads ? '1' : '0', release_mode: state.settings.release_mode ? '1' : '0', eq_detail: sf.eq_detail.value });
        state.settings = res.settings;
        if (res.projects) { state.projects = res.projects; document.dispatchEvent(new CustomEvent('jambi:projects')); }
        if (detail() !== oldDetail) { state.reportKey = null; renderReportFor(); document.dispatchEvent(new CustomEvent('jambi:target')); }
        renderHeader(); renderTrackList(); updateNow(); renderManage(); renderCoverSettings();
        toast('Settings saved');
      } catch (err) { toast(err.message, true); }
    });

    // cover
    $('#cover-file').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const res = await post('api/admin.php', { action: 'upload_cover', file });
        state.settings = res.settings; renderHeader(); renderCoverSettings(); updateNow();
        toast(state.local ? 'Cover saved' : 'Cover uploaded');
      } catch (err) { toast(err.message, true); } finally { e.target.value = ''; }
    });
    $('#cover-remove').addEventListener('click', async () => {
      try {
        const res = await post('api/admin.php', { action: 'remove_cover' });
        state.settings = res.settings; renderHeader(); renderCoverSettings();
        toast('Cover removed');
      } catch (err) { toast(err.message, true); }
    });

  }

  function confirmButton(label, onConfirm) {
    let armed = false, timer;
    const b = h('button', { class: 'btn small danger', text: label, type: 'button' });
    b.addEventListener('click', () => {
      if (!armed) {
        armed = true; b.textContent = 'Sure?'; b.classList.add('confirm');
        timer = setTimeout(() => { armed = false; b.textContent = label; b.classList.remove('confirm'); }, 3000);
        return;
      }
      clearTimeout(timer);
      onConfirm(b);
    });
    return b;
  }

  function renderCoverSettings() {
    const th = $('#cover-thumb');
    if (state.settings.cover) { th.src = state.settings.cover; th.hidden = false; } else { th.hidden = true; th.removeAttribute('src'); }
    $('#cover-remove').hidden = !state.settings.cover;
  }

  function setTracks(tracks) {
    const curId = state.tracks[state.current]?.id;
    const curUrl = state.tracks[state.current]?.url;
    state.tracks = tracks;
    state.current = tracks.findIndex((t) => t.id === curId);
    const cur = state.tracks[state.current];
    if (cur && cur.url !== curUrl) {
      // the playing track was overwritten: load the new file
      const wasPlaying = state.ab === 'track' && !trk().paused;
      trk().src = cur.url; trk().load(); waveDirty = true;
      if (wasPlaying) play();
    }
    if (curId != null && state.current < 0) { trk().pause(); trk().removeAttribute('src'); trk().load(); }
    renderHeader(); renderTrackList(); updateNow(); renderManage(); renderReportFor(); renderLyrics();
    waveDirty = true;
    document.dispatchEvent(new CustomEvent('jambi:tracks'));
  }

  function renderManage() {
    const ul = $('#manage-list');
    if (!ul) return;
    ul.innerHTML = '';
    if (!state.tracks.length) { ul.append(h('p', { class: 'empty', text: 'No tracks yet. Add your first one above.' })); return; }
    state.tracks.forEach((t, i) => {
      const titleIn = h('input', { class: 'text-in', value: t.title, maxlength: 200, 'aria-label': 'Title' });
      titleIn.addEventListener('change', async () => {
        try { setTracks((await post('api/admin.php', { action: 'rename_track', id: t.id, title: titleIn.value.trim() })).tracks); toast('Renamed'); }
        catch (err) { toast(err.message, true); titleIn.value = t.title; }
      });
      titleIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') titleIn.blur(); });
      const meta = h('div', { class: 'meta mono', text: `${t.duration ? fmtTime(t.duration) + ' · ' : ''}${fmtSize(t.size)} · v${t.version} · updated ${t.updated}` });
      const bounceIn = h('input', { class: 'text-in bounce-in mono', value: hasBounce(t) ? String(t.bounce) : '', inputmode: 'numeric', maxlength: 6, placeholder: '–', 'aria-label': 'Bounce number', title: 'Bounce number. Filled from the file name on upload.' });
      bounceIn.addEventListener('change', async () => {
        const v = bounceIn.value.trim();
        if (v && !/^\d{1,6}$/.test(v)) { toast('Bounce must be a number', true); bounceIn.value = hasBounce(t) ? String(t.bounce) : ''; return; }
        try { setTracks((await post('api/admin.php', { action: 'set_bounce', id: t.id, bounce: v })).tracks); toast(v ? `Bounce set to ${v}` : 'Bounce cleared'); }
        catch (err) { toast(err.message, true); bounceIn.value = hasBounce(t) ? String(t.bounce) : ''; }
      });
      bounceIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') bounceIn.blur(); });
      const fileIn = h('input', { type: 'file', accept: '.mp3,.wav,.flac,audio/mpeg,audio/wav,audio/x-wav,audio/flac' });
      fileIn.addEventListener('change', async () => {
        const file = fileIn.files[0];
        if (!file) return;
        try {
          meta.textContent = (state.local || state.deviceAudio) ? 'Saving…' : 'Uploading 0%…';
          meta.textContent = 'Reading file…';
          const waveform = await peaksFromBlob(file);
          const { bounce } = parseUploadName(file.name, state.settings.artist);
          const upload_id = await sendAudio(file, 'track', (tx, p) => { meta.textContent = statusText(tx, p); }, t.id);
          const res = await post('api/admin.php', { action: 'replace_file', id: t.id, bounce: bounce != null ? String(bounce) : '', upload_id, duration: await fileDuration(file), waveform });
          setTracks(res.tracks); showStorage(res.storage);
          toast(`“${t.title}” replaced with ${file.name}` + (bounce != null ? ` (bounce ${bounce})` : ' (no bounce number in the file name)'));
        } catch (err) { toast(err.message, true); renderManage(); }
      });
      const lyr = h('textarea', { class: 'text-in lyrics-edit', rows: 8, placeholder: 'Lyrics (optional, shown on the public player)', hidden: true });
      lyr.value = t.lyrics || '';
      const lyrSave = h('button', { class: 'btn small primary', type: 'button', text: 'Save lyrics', hidden: true });
      lyrSave.addEventListener('click', async () => {
        try { setTracks((await post('api/admin.php', { action: 'save_lyrics', id: t.id, lyrics: lyr.value })).tracks); toast('Lyrics saved'); }
        catch (err) { warnMigration(err); toast(err.message, true); }
      });
      const lyrBtn = h('button', { class: 'btn small', type: 'button', text: t.lyrics ? 'Lyrics ✓' : 'Lyrics' });
      lyrBtn.addEventListener('click', () => { lyr.hidden = !lyr.hidden; lyrSave.hidden = lyr.hidden; if (!lyr.hidden) lyr.focus(); });
      const move = async (dir) => {
        const ids = state.tracks.map((x) => x.id);
        const j = i + dir;
        if (j < 0 || j >= ids.length) return;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        try { setTracks((await post('api/admin.php', { action: 'reorder', ids: JSON.stringify(ids) })).tracks); }
        catch (err) { toast(err.message, true); }
      };
      ul.append(h('li', null,
        h('span', { class: 'num', text: i + 1 }),
        h('div', null, h('div', { class: 'title-row' }, titleIn, h('label', { class: 'bounce-field' }, 'Bounce', bounceIn)), meta, lyr, lyrSave),
        h('div', { class: 'acts' },
          lyrBtn,
          h('button', { class: 'btn small', type: 'button', text: '↑', title: 'Move up', disabled: i === 0, onclick: () => move(-1) }),
          h('button', { class: 'btn small', type: 'button', text: '↓', title: 'Move down', disabled: i === state.tracks.length - 1, onclick: () => move(1) }),
          t.device && !t.url ? attachHere('track', t, meta) : null,
          h('label', { class: 'btn small file-pick', title: 'A new file that replaces this one' }, 'Replace file', fileIn),
          confirmButton('Delete', async (b) => {
            b.disabled = true;
            try { setTracks((await post('api/admin.php', { action: 'delete_track', id: t.id })).tracks); toast(`Deleted “${t.title}”`); }
            catch (err) { toast(err.message, true); b.disabled = false; }
          }))));
    });
  }

  // free accounts: give a track / reference that was added in another browser its audio here
  // (the same bounce; nothing changes on the server). WAVs are stored as FLAC like any other.
  function attachHere(kind, item, statusEl) {
    const input = h('input', { type: 'file', accept: '.mp3,.wav,.flac,audio/mpeg,audio/wav,audio/x-wav,audio/flac' });
    input.addEventListener('change', async () => {
      let file = input.files[0];
      if (!file) return;
      try {
        if (/\.wav$/i.test(file.name)) file = await wavToFlac(file, (tx, p) => { if (statusEl) statusEl.textContent = statusText(tx, p); });
        await LOCAL.attachDevice(file, kind, item.id, kind === 'track' ? item.version : 1);
        if (kind === 'track') setTracks((await LOCAL.fillDevice({ tracks: state.tracks.map((x) => ({ ...x })) })).tracks);
        else setRefs((await LOCAL.fillDevice({ refs: state.refs.map((x) => ({ ...x })) })).refs);
        LOCAL.storage().then(showStorage).catch(() => {});
        toast(`Added the audio for “${item.title}” in this browser`);
      } catch (err) { toast(err.message, true); if (kind === 'track') renderManage(); }
    });
    return h('label', { class: 'btn small primary file-pick', title: `The ${kind === 'track' ? 'track' : 'reference'} was added in another browser: pick the same file to use it here` }, 'Add audio here', input);
  }

  function compareWithRef(ref) {
    const t = state.tracks[state.current] || state.tracks[0];
    if (!t) return toast('Upload an album track first', true);
    if (!window.JAMBI_APP.compareWith) return;
    $('#admin-tabs button[data-tab=compare]').click();
    window.JAMBI_APP.compareWith({ kind: 'track', id: t.id }, { kind: 'ref', id: ref.id });
  }

  function setRefs(refs) {
    state.refs = refs;
    const sel = $('#ref-select');
    const cur = state.refId;
    sel.innerHTML = '';
    sel.append(h('option', { value: '', text: refs.length ? 'Choose a reference…' : 'No reference tracks yet' }));
    refs.forEach((r) => sel.append(h('option', { value: String(r.id), text: r.title })));
    sel.value = refs.some((r) => String(r.id) === cur) ? cur : '';
    if (sel.value !== cur) loadRef(sel.value);
    refreshTargetSelect();
    renderReportFor();
    document.dispatchEvent(new CustomEvent('jambi:refs'));
    const ul = $('#ref-list');
    ul.innerHTML = '';
    if (!refs.length) { ul.append(h('p', { class: 'empty', text: 'No reference tracks yet. Add a few commercial alt-rock masters you like.' })); return; }
    refs.forEach((r, i) => ul.append(h('li', null,
      h('span', { class: 'num', text: i + 1 }),
      h('div', null, h('div', { text: r.title }), h('div', { class: 'meta mono', text: `${r.file} · ${(r.format || 'mp3').toUpperCase()} · ${fmtSize(r.size)}${r.device && !r.url ? ' · not in this browser' : ''}` })),
      h('div', { class: 'acts' },
        r.device && !r.url ? attachHere('ref', r, null) : null,
        h('button', { class: 'btn small', type: 'button', text: 'Use for A/B', onclick: () => { $('#ref-select').value = String(r.id); loadRef(String(r.id)); $('#admin-tabs button[data-tab=analysis]').click(); } }),
        h('button', { class: 'btn small', type: 'button', text: 'Report', title: 'Load it and show its full-track report', onclick: () => { $('#ref-select').value = String(r.id); state.reportSrc = 'ref'; $$('#report-src button').forEach((b) => b.classList.toggle('on', b.dataset.v === 'ref')); loadRef(String(r.id)); $('#admin-tabs button[data-tab=analysis]').click(); } }),
        h('button', { class: 'btn small', type: 'button', text: 'Compare', title: 'Compare the current album track with this reference', onclick: () => compareWithRef(r) }),
        confirmButton('Delete', async (b) => {
          b.disabled = true;
          try {
            const res = await post('api/admin.php', { action: 'delete_ref', id: r.id });
            state.analysis.delete('ref:' + r.id);
            const u = refBlobs.get(String(r.id)); if (u) { URL.revokeObjectURL(u); refBlobs.delete(String(r.id)); }
            setRefs(res.refs); toast('Reference deleted');
          } catch (err) { toast(err.message, true); b.disabled = false; }
        })))));
  }

  let adminInit = false;
  async function enableAdmin() {
    state.admin = true;
    document.body.classList.add('admin-mode');
    $('#admin').hidden = false;
    $('#admin-bar').hidden = false;
    updateDock();
    if (!adminInit) { adminInit = true; initAdminControls(); }
    const sf = $('#settings-form');
    sf.artist.value = state.settings.artist;
    sf.album_title.value = state.settings.album_title;
    sf.kind.value = state.settings.kind || 'lp';
    sf.eq_detail.value = String(detail());
    renderCoverSettings();
    $$('.help-btn.on-eq').forEach((b) => { b.hidden = false; });
    renderTrackList(); renderManage(); renderReportFor();
    if (engine.ctx) engine.loadMeter();
    document.dispatchEvent(new CustomEvent('jambi:admin'));
    try { setRefs((await getJSON('api/admin.php?action=refs')).refs); } catch (e) { toast('Could not load references: ' + e.message, true); }
    await loadSaved();
    document.dispatchEvent(new CustomEvent('jambi:saved'));
    backfillWaveforms();
  }

  // ======================================================================= boot
  // the album site (jambi.co.uk, data-site=album): the featured project's player, nothing else.
  // mixhog.app (app): visitors see the landing page (site.js), ?view=projects lists the
  // published projects, ?project=N plays one; members get their own project and its tools.
  async function boot() {
    loadColors();
    requestAnimationFrame(frame);
    const site = document.body.dataset.site || 'app';
    const q = new URLSearchParams(location.search);
    const pid = site === 'app' ? q.get('project') : null;
    let s = null;
    if (site === 'app') { try { s = await getJSON('api/session.php'); } catch (e) { /* public */ } }
    // local storage mode: ?local, or a local project's id (L3). No account needed; the tools are on.
    state.local = site === 'app' && !!LOCAL && (q.has('local') || LOCAL.isLocalId(pid));
    if (state.local) {
      document.body.dataset.store = 'local';
      // static labels written for uploads get their on-this-device wording (data-local in index.php)
      $$('[data-local]').forEach((el) => { el.textContent = el.dataset.local; });
      s = { ...(s || { user: null, admin: false, csrf: null }), local: true };
      try { s.storage = await LOCAL.storage(); } catch (e) { /* shown when it fails for real */ }
    }
    // accounts: references follow the account (free = this browser), tracks follow their project
    state.refsDevice = !state.local && !!LOCAL && !!(s && s.user && s.user.plan === 'free');
    if (state.refsDevice) { try { s.storage = await LOCAL.storage(); } catch (e) { /* shown when it fails for real */ } }
    state.session = s;
    if (s && s.user) state.csrf = s.csrf;
    const view = site === 'album' ? 'player'
      : (pid || state.local || (s && s.user)) ? 'player' : 'landing';
    state.view = view;
    document.body.dataset.view = view;
    // index.php serves the player hidden, so visitors and crawlers see only the landing page
    if (view === 'player') ['.album-head', '.player', '.tracklist'].forEach((sel) => { $(sel).hidden = false; });
    document.dispatchEvent(new CustomEvent('jambi:view', { detail: { view, site, project: pid } }));
    if (view === 'player') {
      try {
        // logged in: your current project; ?project=: that published one; album site: the featured one
        const d = await getJSON('api/tracks.php' + (pid ? `?project=${encodeURIComponent(pid)}` : ''));
        state.settings = d.settings;
        state.tracks = d.tracks;
        state.projectId = d.settings.id;
        state.projects = d.projects;
        state.owner = d.owner;
        // a "this computer" project (or any project of a free account): its audio is in this
        // browser (local-store.js "device"); the upload wording reads as local mode
        state.deviceAudio = !state.local && !!LOCAL && !!(s && s.user) && !!d.owner && (state.refsDevice || d.settings.storage === 'device');
        if (state.deviceAudio) {
          document.body.dataset.store = 'device';
          $$('[data-local]').forEach((el) => { el.textContent = el.dataset.local; });
          if (s.storage && !s.storage.local) { try { s.storage = await LOCAL.storage(); } catch (e) { /* shown when it fails for real */ } }
        }
      } catch (e) {
        $('#track-list').innerHTML = '';
        $('#track-list').append(h('p', { class: 'empty', text: e.message === 'Project not found' ? 'This project isn\'t published (or doesn\'t exist).' : 'Could not load tracks: ' + e.message }));
      }
      renderHeader();
      if (state.tracks.length || !$('#track-list').children.length) renderTrackList();
      updateNow();
      waveDirty = true;
    }
    // accounts.js shows who is logged in and their projects; the tools switch on for the
    // project's owner (state.admin = "my project's tools are on", for testers too)
    if (site === 'app') document.dispatchEvent(new CustomEvent('jambi:session', { detail: s || { user: null } }));
    if (state.local) ping('open_local'); else if (s && s.user) ping('open_account');
    if (state.owner) await enableAdmin();
  }
  // Internal API for the feature modules (help.js, compare.js, album.js, plugin-link.js)
  window.JAMBI_APP = {
    h, $, $$, fmt, fmtTime, fmtSide, fmtSize, clamp, dbp, css, COLORS, toast, post, getJSON, fitCanvas,
    engine, state, attachMedia, pauseOthers, analyseArrayBuffer, runWorkerJob, renderReport, summarize, zoneDeltas,
    chart, chartDraws, LOGX, freqAxis, dbAxis, polyline, targetCurve, alignOffset, specOf, targetAt, matchOffset, drawTonalCurves, detail, DETAIL_LABEL, analyseTrack, saveAnalysis,
    saved, loadSaved, trackLabel, soloRange, selectSolo, setTracks,
    parseUploadName, verLabel, refBlobUrl, analyseRef, enableAdmin, showStorage, ping, sendAudio, LOCAL,
  };
  // after every script on the page has run, so the feature modules hear the first events
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
