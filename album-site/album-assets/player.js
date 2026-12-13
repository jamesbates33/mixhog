/* jambi.co.uk album player. The album comes from the page (#album-data, built by index.php from the
   synced album and the admin's display settings).
   Desktop: two audio "decks" (the next track starts without a gap) and a real-time EQ (Web Audio).
   Phones: one plain audio element, no Web Audio. Mobile Chromium (Brave, Chrome on Android) only lets
   an element start without a tap if it was first started by a tap, and won't preload one that wasn't,
   so a second deck can't take over; and audio routed through Web Audio can stop when the screen locks.
   One element that keeps the tap's permission plays an album through, screen off included. */
(() => {
  'use strict';
  const A = JSON.parse(document.getElementById('album-data').textContent);
  const $ = (s) => document.querySelector(s);
  const tracks = A.tracks;
  const items = [...document.querySelectorAll('#tracks li')];
  const MOBILE = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const decks = MOBILE ? [new Audio()] : [new Audio(), new Audio()];
  decks.forEach((d) => { d.preload = 'metadata'; });
  if (MOBILE) document.body.classList.add('mobile');
  let deck = 0, cur = -1, started = false;
  // a tiny silent WAV: playing it during a tap "unlocks" the spare deck for later, tap-free starts
  const SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  let spareUnlocked = MOBILE;
  const el = () => decks[deck];
  const spare = () => decks[decks.length - 1 - deck];   // phones: the same element

  const fmt = (s) => {
    if (!isFinite(s) || s < 0) s = 0;
    s = Math.floor(s);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  // ---------------------------------------------------------------- loading and transport
  function load(i, autoplay) {
    if (i < 0 || i >= tracks.length) return;
    decks.forEach((d) => { if (!d.paused) d.pause(); });
    const d = el();
    d._next = null;
    spare()._next = null;
    d.src = tracks[i].url;
    d.load();
    cur = i;
    changed();
    if (autoplay) play();
  }
  function changed() {
    const t = tracks[cur];
    $('#now-title').textContent = t ? `${t.n}. ${t.title}` : ' ';
    items.forEach((li, j) => li.classList.toggle('current', j === cur));
    if ('mediaSession' in navigator && t) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title, artist: A.artist, album: A.title,
        artwork: A.cover ? [{ src: new URL(A.cover, location.href).href, sizes: '512x512' }] : [],
      });
    }
    drawWave();
  }
  async function play() {
    if (cur < 0) load(0, false);
    eq.ensure();
    unlockSpare();
    try {
      await el().play();
      hint('');
    } catch (e) {
      // NotAllowedError: the browser wants a tap first (autoplay rules). AbortError: a newer load won.
      if (e.name !== 'AbortError') hint('Tap play to continue');
      state();
    }
  }
  // desktop: start the spare deck once during a tap, so the gapless hand-over may start it later
  function unlockSpare() {
    if (spareUnlocked) return;
    spareUnlocked = true;
    const s = spare();
    if (s.getAttribute('src')) return;
    s.muted = true;
    s.src = SILENT;
    s.play().then(() => { s.pause(); }).catch(() => { spareUnlocked = false; })
      .finally(() => { s.muted = false; if (s.src === SILENT) s.removeAttribute('src'); });
  }
  function hint(text) {
    const t = $('#now-hint');
    if (t) { t.textContent = text; t.hidden = !text; }
  }
  const toggle = () => (el().paused ? play() : el().pause());
  const next = () => { if (cur < tracks.length - 1) load(cur + 1, true); };
  const prev = () => {
    if (el().currentTime > 3 || cur <= 0) { el().currentTime = 0; return; }
    load(cur - 1, true);
  };

  decks.forEach((d) => {
    d.addEventListener('play', () => { if (d === el()) state(); });
    d.addEventListener('pause', () => { if (d === el()) state(); });
    d.addEventListener('ended', () => {
      if (d !== el()) return;                     // a deck that already handed over (gapless)
      if (cur >= tracks.length - 1) { state(); return; }
      // the hand-over didn't happen (background tab, not loaded in time): use the preloaded spare
      // if it's ready, else load the next track into this deck, which keeps its tap permission
      const s = spare(), nt = tracks[cur + 1];
      if (s !== d && s._next === nt.url && s.readyState >= 2) handOver(); else load(cur + 1, true);
    });
    d.addEventListener('loadedmetadata', () => { if (d === el()) tick(); });
    // drives the gapless timing too when the animation loop is paused (background tab)
    d.addEventListener('timeupdate', () => { if (d === el() && document.hidden) { tick(); gapless(); } });
  });

  // Gapless: preload the next track on the spare deck and start it right as this one ends.
  function gapless() {
    if (!A.gapless || decks.length < 2) return;
    const d = el(), nt = tracks[cur + 1];
    if (!nt || d.paused || !isFinite(d.duration)) return;
    const left = d.duration - d.currentTime, s = spare();
    if (left < 20 && s._next !== nt.url) {
      s.preload = 'auto'; s.src = nt.url; s.load(); s._next = nt.url;
    }
    if (left <= 0.035 && s._next === nt.url && s.readyState >= 3) handOver();
  }
  // start the preloaded spare deck and make it current, only once it has really started
  function handOver() {
    const s = spare(), old = el(), next = cur + 1;
    if (s._handing) return;
    s._handing = true;
    s.currentTime = 0;
    s.play().then(() => {
      s._next = null;
      deck = decks.indexOf(s);                    // the old deck plays out its last few ms on its own
      cur = next;
      changed();
      state();
      hint('');
    }).catch(() => {
      // the browser refused (no tap permission): carry on with the old deck instead
      s._next = null;
      if (old.ended || old.paused) load(next, true);
    }).finally(() => { s._handing = false; });
  }

  function state() {
    const playing = !el().paused;
    document.body.classList.toggle('playing', playing);
    $('#toggle').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    if (playing && !started) { started = true; document.body.classList.add('started'); }
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }
  function tick() {
    const d = el();
    $('#now-time').textContent = `${fmt(d.currentTime)} / ${fmt(isFinite(d.duration) ? d.duration : tracks[cur] && tracks[cur].duration)}`;
    drawWave();
  }

  $('#toggle').addEventListener('click', toggle);
  $('#play-all').addEventListener('click', () => { if (cur < 0) load(0, true); else play(); $('#player').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
  $('#next').addEventListener('click', next);
  $('#prev').addEventListener('click', prev);
  items.forEach((li, i) => li.querySelector('.t-play').addEventListener('click', () => {
    if (i === cur) toggle(); else load(i, true);
  }));
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, button, a')) return;
    if (e.code === 'Space') { e.preventDefault(); toggle(); }
  });
  if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', play);
    navigator.mediaSession.setActionHandler('pause', () => el().pause());
    navigator.mediaSession.setActionHandler('nexttrack', next);
    navigator.mediaSession.setActionHandler('previoustrack', prev);
  }

  // ---------------------------------------------------------------- waveform seek bar
  const wave = $('#wave');
  function fit(c) {
    const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    return [w, h, dpr];
  }
  function drawWave() {
    const [w, h] = fit(wave), g = wave.getContext('2d');
    g.clearRect(0, 0, w, h);
    const t = tracks[cur] || tracks[0];
    const d = el();
    const dur = isFinite(d.duration) ? d.duration : (t && t.duration) || 0;
    const pos = cur >= 0 && dur ? d.currentTime / dur : 0;
    const peaks = (t && t.waveform) || null;
    const bars = Math.max(40, Math.floor(w / (3 * (window.devicePixelRatio || 1))));
    const bw = w / bars;
    for (let i = 0; i < bars; i++) {
      let v = 0.35;
      if (peaks && peaks.length) {
        const a = Math.floor((i / bars) * peaks.length), b = Math.max(a + 1, Math.floor(((i + 1) / bars) * peaks.length));
        let m = 0;
        for (let k = a; k < b && k < peaks.length; k++) m = Math.max(m, peaks[k]);
        v = m / 255;
      }
      const bh = Math.max(2, v * (h - 4));
      g.fillStyle = i / bars < pos ? '#2dd4bf' : 'rgba(230,238,240,.22)';
      g.fillRect(i * bw + bw * 0.15, (h - bh) / 2, bw * 0.7, bh);
    }
  }
  function seekAt(x) {
    if (spare() !== el()) { spare()._next = null; }
    const r = wave.getBoundingClientRect();
    if (cur < 0) load(0, false);
    const d = el(), dur = isFinite(d.duration) ? d.duration : tracks[cur].duration;
    if (!dur) return;
    d.currentTime = Math.min(dur - 0.05, Math.max(0, ((x - r.left) / r.width) * dur));
    tick();
  }
  let dragging = false;
  wave.addEventListener('pointerdown', (e) => { dragging = true; wave.setPointerCapture(e.pointerId); seekAt(e.clientX); });
  wave.addEventListener('pointermove', (e) => { if (dragging) seekAt(e.clientX); });
  wave.addEventListener('pointerup', () => { dragging = false; });
  window.addEventListener('resize', () => { drawWave(); eq.draw(); });

  // ---------------------------------------------------------------- real-time EQ (1/3-octave bars)
  const eq = (() => {
    const c = $('#eq');
    let ctx = null, an = null, buf = null, bands = null;
    const level = new Float32Array(31).fill(0), peak = new Float32Array(31).fill(0);
    function ensure() {
      if (MOBILE) return;                         // phones: plain playback, no Web Audio (see the top)
      if (ctx) { if (ctx.state !== 'running') ctx.resume().catch(() => {}); return; }
      const AC = window.AudioContext || window['webkitAudioContext'];
      if (!AC) return;
      ctx = new AC();
      an = ctx.createAnalyser();
      an.fftSize = 8192;
      an.smoothingTimeConstant = 0.6;
      decks.forEach((d) => ctx.createMediaElementSource(d).connect(an));
      an.connect(ctx.destination);
      buf = new Float32Array(an.frequencyBinCount);
      const hz = ctx.sampleRate / an.fftSize;
      bands = [];
      for (let i = 0; i < 31; i++) {          // 20 Hz .. 20 kHz, 1/3 octave
        const f = 20 * Math.pow(2, i / 3), lo = f / Math.pow(2, 1 / 6), hi = f * Math.pow(2, 1 / 6);
        bands.push([Math.max(1, Math.floor(lo / hz)), Math.max(1, Math.ceil(hi / hz))]);
      }
    }
    function draw() {
      const [w, h] = fit(c), g = c.getContext('2d');
      if (an) an.getFloatFrequencyData(buf);
      const playing = !el().paused;
      g.clearRect(0, 0, w, h);
      const bw = w / 31;
      for (let i = 0; i < 31; i++) {
        let target = 0;
        if (an && playing) {
          let p = 0, n = 0;
          for (let k = bands[i][0]; k <= bands[i][1] && k < buf.length; k++) { p += Math.pow(10, buf[k] / 10); n++; }
          // power sum in the band, tilted +3 dB/oct so a mix looks roughly flat, mapped from -70..-10 dB
          const db = 10 * Math.log10(p + 1e-12) + 3 * Math.log2((20 * Math.pow(2, i / 3)) / 1000);
          target = Math.min(1, Math.max(0, (db + 70) / 60));
        }
        level[i] += (target - level[i]) * (target > level[i] ? 0.5 : 0.12);
        peak[i] = Math.max(level[i], peak[i] - 0.006);
        const bh = level[i] * (h - 3);
        const grd = g.createLinearGradient(0, h, 0, 0);
        grd.addColorStop(0, 'rgba(45,212,191,.25)');
        grd.addColorStop(1, 'rgba(45,212,191,.85)');
        g.fillStyle = grd;
        g.fillRect(i * bw + 1, h - bh, bw - 2, bh);
        g.fillStyle = 'rgba(251,191,36,.9)';
        if (peak[i] > 0.02) g.fillRect(i * bw + 1, h - peak[i] * (h - 3) - 2, bw - 2, 2);
      }
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden && ctx && ctx.state !== 'running') ctx.resume().catch(() => {}); });
    return { ensure, draw };
  })();

  // ---------------------------------------------------------------- animation loop
  (function frame() {
    if (!el().paused) { tick(); gapless(); }
    if (!MOBILE) eq.draw();
    requestAnimationFrame(frame);
  })();
  changed();
  cur = -1;
  items.forEach((li) => li.classList.remove('current'));
  $('#now-title').textContent = `${tracks[0].n}. ${tracks[0].title}`;
  $('#now-time').textContent = `0:00 / ${fmt(tracks[0].duration)}`;
})();
