/* In-app help: "?" buttons open a drawer explaining each panel; the Help tab has the workflow guide.
   All content is static HTML written here (no user input). */
(() => {
  'use strict';
  const A = window.JAMBI_APP;
  if (!A) return;
  const { $, $$ } = A;

  const T = {
    eq: {
      title: 'Graphic EQ',
      html: `
<p>Live 1/3-octave spectrum of whatever is playing. Each bar is one band (25 Hz – 20 kHz), measured as RMS level in dB. The thin line above each bar is the <b>peak hold</b>.</p>
<h4>How to read it</h4>
<ul>
<li>Mastered rock usually looks fairly level from ~60 Hz up to ~2 kHz, then slopes down towards the top. A single bar sticking up above its neighbours is a build-up.</li>
<li><b>Dashed line</b> (admin): the target curve, lined up to your track's level, with a shaded ± tolerance band.</li>
<li><b>Amber line</b> (admin): the last ~4 s average of your track. Compare that to the target, not the jumpy bars.</li>
<li><b>Mid/Side view</b>: bars are the centre (mid), the violet line is the stereo difference (side). Side should sit well below mid in the low end.</li>
</ul>
<p class="note">The bars are slow on purpose (about 0.2 s analysis window) so the low bands are accurate.</p>`,
    },
    match: {
      title: 'Match band to target',
      html: `
<p>Hear what your mix would sound like if one band sat on the target curve, before you touch an EQ in your DAW.</p>
<ul>
<li>Click one or more bands (the same ranges as Solo and the report's findings), or <b>All</b> for the whole spectrum. Click a band again to drop it, and <b>Off</b> to hear your mix as it is.</li>
<li>MixHog compares your track with the target (a genre, or a <b>Ref:</b> target for a reference track) one 1/3 octave at a time and sets bell filters to close the gap, up to ±9 dB each.</li>
<li>It uses the full-track report when there is one. Otherwise it uses everything that has played since the track started, so give it a few seconds.</li>
<li>The level is matched, so a boost doesn't win just because it's louder.</li>
<li>The line under the buttons lists the change per band. Those are the moves to try on your mix bus, or better, on the parts that live in that band.</li>
<li>Like Solo, it changes what you hear only. The meters keep measuring your real mix.</li>
</ul>`,
    },
    monitoring: {
      title: 'Monitoring tools',
      html: `
<p>These change what you <b>hear</b>. The meters always measure the real mix, so you can solo things without breaking the readings.</p>
<h4>Listen</h4>
<ul>
<li><b>Mono</b>: L+R folded together. If a guitar disappears or the low end thins out, something is out of phase or over-widened.</li>
<li><b>Side only</b>: just the stereo difference (L−R). You should hear reverb, wide guitars and cymbals, and very little bass or kick. Bass in the side channel = loose low end.</li>
</ul>
<h4>Solo band</h4>
<p>Plays only the frequency regions you pick (steep 24 dB/oct filters). Click bands to add or remove them, so you can hear e.g. Sub + Bass together, or Sub with Upper mids; <b>Off</b> clears them. This is the fastest way to find problems by ear:</p>
<ul>
<li><b>Sub (20–56)</b>: is it one controlled note, or a rumble that never stops?</li>
<li><b>Bass (56–140)</b>: can you tell kick and bass apart, or is it one blob?</li>
<li><b>Low mids (140–450)</b>: the mud zone in rock. If it sounds like a cardboard box, too much is stacking here.</li>
<li><b>Upper mids (1.8–5.5k)</b>: harshness. Should be exciting, not tiring.</li>
<li><b>Presence (5.5–9.5k)</b>: sibilance and cymbal fizz.</li>
<li>The solo bands are the same ranges as the low-end dials and the report's findings, so you can hear exactly what a finding is about.</li>
</ul>
<h4>Target curve</h4>
<p>The genre targets (rock, metal, pop, hip-hop, R&B, electronic, folk, country, jazz and classical) are approximate balances for each style, each with its usual master loudness range. Choose a <b>Ref:</b> target to compare against a specific reference track instead. That's more reliable.</p>
<h4>Detail</h4>
<p>Settings → <b>Analyser detail</b> sets how many points every frequency view uses, from 1/3 octave (30 bars, classic graphic EQ) to 1/24 octave (240 points). The live EQ, the report, Compare and Album all use the same measurement, so they always agree. More detail shows narrow resonances. Less detail shows the overall balance more clearly. Levels are shown per 1/3 octave at every setting, so curves don't move up or down when you change it.</p>`,
    },
    ab: {
      title: 'Reference A/B',
      html: `
<p>Switch instantly between your mix (A) and a commercial reference (B). With <b>Loudness match</b> on, the reference is turned down (or up) to the same integrated loudness as your mix, so you judge <b>tone and balance, not volume</b>. A louder track always sounds “better” for a few seconds.</p>
<h4>What to listen for</h4>
<ul>
<li>Is your low end as tight and as loud <i>relative to the guitars</i>?</li>
<li>Do your vocals sit as far forward?</li>
<li>Is the top end as bright, or is yours dull/harsh by comparison?</li>
<li>Switch in the same section of both songs (chorus vs chorus).</li>
</ul>
<p class="note">Pick references in the same style and tempo range. Upload 2–3, not 10. WAV or FLAC references give the most accurate readings. MP3 is fine for A/B listening.</p>`,
    },
    loudness: {
      title: 'Loudness meters',
      html: `
<p>Measured to ITU-R BS.1770 / EBU R128, the same standard Spotify and Apple use.</p>
<ul>
<li><b>Momentary</b> (400 ms): very jumpy, shows individual hits.</li>
<li><b>Short-term</b> (3 s): the one to watch while playing. Choruses should be louder than verses.</li>
<li><b>Integrated</b>: the whole song so far, with quiet parts gated out. This is the number streaming services normalise to. Press <b>Reset</b> before playing a song from the start.</li>
<li><b>Peak (sample)</b>: highest sample value. See the full report for <b>true peak</b>, which catches peaks between samples.</li>
</ul>
<h4>Typical alt-rock numbers</h4>
<p class="note">Other genres differ: the report and the hint under the meters use the range for the target you pick.</p>
<ul>
<li>Unmastered mix: −20 to −14 LUFS integrated, peaks below −3 dBFS.</li>
<li>Master: −11 to −7 LUFS integrated, true peak ≤ −1 dBTP.</li>
<li>Spotify/YouTube play at −14, Apple Music at −16. A −8 LUFS master is simply turned down 6 dB, so extra loudness buys nothing on streaming.</li>
</ul>`,
    },
    stereo: {
      title: 'Stereo: vectorscope and correlation',
      html: `
<p>The <b>vectorscope</b> plots left against right. Mono content draws a vertical line (M); wide content spreads sideways. A healthy rock mix is a fuzzy shape taller than it is wide.</p>
<ul>
<li>Shape leaning towards <b>L</b> or <b>R</b>: the mix is lopsided.</li>
<li>Wide horizontal smear: lots of out-of-phase content that will cancel in mono.</li>
</ul>
<p><b>Phase correlation</b> (−1 to +1):</p>
<ul>
<li><b>+1</b>: mono. <b>+0.3 to +0.9</b>: normal stereo mix.</li>
<li><b>0 to +0.3</b>: very wide, check it in Mono.</li>
<li><b>Below 0</b>: phase problems, parts will disappear on mono speakers, phones and club PA.</li>
</ul>`,
    },
    lowend: {
      title: 'Low end meters',
      html: `
<p>Each needle compares the last ~4 s of your track to the target curve, in dB. The green zone is the tolerance.</p>
<ul>
<li><b>Sub 20–56 Hz</b>: too high (red/amber to the right) = subs too loud. Eats headroom, makes the master pump, and sounds bloated on big systems. Check kick/bass sub tails and high-pass everything else.</li>
<li><b>Bass 56–140 Hz</b>: kick and bass guitar body. High = boomy, low = thin.</li>
<li><b>Low-mid 140–450 Hz</b>: rock's mud zone. Stacked rhythm guitars, bass harmonics and room mics pile up here. High = muddy/boxy.</li>
<li><b>Low-end width</b>: side energy below 120 Hz compared to mid. Should be well to the left (−18 dB or lower). Wide bass sounds loose and causes problems on vinyl and mono systems.</li>
</ul>
<p class="note">Different sections of a song read differently. Judge on the chorus or the busiest part.</p>`,
    },
    report: {
      title: 'Reading the full-track report',
      html: `
<p>Analyses the whole uploaded MP3 in your browser and saves the summary, so the next version can be compared with it.</p>
<p>Switch <b>Mix / Reference</b> to see the same report for the loaded reference track. Read the two reports side by side to see what “good” looks like in numbers, or press <b>Compare mix vs reference</b> for a direct B − A view.</p>
<h4>The numbers</h4>
<ul>
<li><b>Integrated</b>: whole-song loudness (LUFS). See Loudness help for targets.</li>
<li><b>True peak</b>: the real peak including inter-sample overs (4× oversampled). Keep ≤ −1 dBTP for streaming.</li>
<li><b>Max short-term</b>: loudest 3 s, usually the last chorus.</li>
<li><b>Loudness range (LRA)</b>: how much the loudness moves across the song. Rock masters: about 3–8 LU. Under 3 = flat wall of sound.</li>
<li><b>PLR</b> (peak-to-loudness): true peak minus integrated. Under 7 dB = heavily limited/squashed. 8–11 dB is punchy rock.</li>
<li><b>Crest factor</b>: peak vs RMS. A similar idea to PLR, without loudness weighting.</li>
<li><b>Correlation</b>: average stereo phase (see Stereo help).</li>
<li><b>Clipping</b>: samples over 0 dBFS (overs) or runs of flat-topped samples.</li>
</ul>
<h4>Charts</h4>
<ul>
<li><b>Tonal balance</b>: your track (teal) vs the target (dashed) with tolerance. Amber/red dots are bands outside tolerance. A violet dotted line is the previous version.</li>
<li><b>Mid/Side spectrum</b>: centre vs stereo energy per band. In the red-tinted area (below 120 Hz) the violet side line should be far below the teal one.</li>
<li><b>Spectrogram</b>: frequency over time. A bright horizontal line that never moves is a resonance or a droning note. A band that gets brighter in the chorus shows where things stack up. Click to jump there.</li>
<li><b>Resonances</b>: narrow peaks standing out of the average spectrum. Low ones (below 140 Hz) are often just the song's key, so solo the band and listen before cutting.</li>
</ul>
<h4>Changes since previous version</h4>
<p>After you overwrite a track and analyse again, the report shows what moved (and from which bounce): loudness, peaks, and each tonal zone in dB. Use it to check a mix note was actually applied (“pull the subs down 2 dB” shows as Sub −2.0).</p>`,
    },
    compare: {
      title: 'Compare',
      html: `
<p>Compare any two of these: a local WAV/FLAC/MP3 (it stays on your computer, nothing is uploaded), an uploaded album track, or a reference track. Drop a file on A or B, or pick from the list under it. Typical uses:</p>
<ul>
<li>Mix bounce 3 vs bounce 4: did the change help?</li>
<li>Your premaster vs the master: what did mastering actually do?</li>
<li>Your mix vs a reference track. Choose <b>Compare</b> on the References tab to load the current album track as A and the reference as B in one step.</li>
</ul>
<h4>Reading it</h4>
<ul>
<li><b>A/B listening</b> keeps your place when you switch. Leave <b>Loudness match</b> on: B is set to A's integrated loudness.</li>
<li><b>Side by side</b>: B − A for every metric. Highlighted values changed meaningfully.</li>
<li><b>Tonal difference</b>: B's curve is level-matched to A, so only the shape differs. The bars underneath are B − A per band: up = B has more there.</li>
<li>Each file also gets its own full report (expand it).</li>
</ul>`,
    },
    album: {
      title: 'Album consistency',
      html: `
<p>Every track's latest saved analysis in one table, so songs that will sound out of place on the album stand out.</p>
<ul>
<li><b>LUFS</b>: highlighted when more than 1.5 LU from the album median. Ballads can be a bit quieter on purpose; anything else should be close.</li>
<li><b>Zone columns</b>: each track's tone minus the <i>album average</i> tone, in dB. +3 in Low mids means that track is muddier than its neighbours.</li>
<li><b>Album tone chart</b>: <b>Tonal balance</b> is the same chart as the report (pick one track and it matches its report exactly). <b>Difference from album average</b> shows each track minus the average, so the flatter the line, the more it belongs. Click the track chips to choose which lines show.</li>
<li><b>⚠</b>: the saved analysis is for an older version. Use “Analyse missing / outdated”.</li>
</ul>`,
    },
  };

  const WORKFLOW = `
<h2>Mix review workflow</h2>
<p>A repeatable pass for each new version. Ten minutes per song.</p>
<ol class="workflow">
<li><b>Upload</b> the new version (Tracks → Replace file). The old file is replaced and the version number goes up.</li>
<li><b>Analyse</b> it (Mix analysis → Analyse). Read the <i>Changes since previous version</i> chips first: did your last mix notes land?</li>
<li><b>Loudness & peaks.</b> Mix: integrated −20 to −14 LUFS, true peak below −3 dBTP leaves room for mastering. Master: −11 to −7 LUFS, true peak ≤ −1 dBTP, PLR 8–11 dB.</li>
<li><b>Tonal balance.</b> Load a reference and pick it as the target. Look for zones outside tolerance, especially Sub and Low mids.</li>
<li><b>Low end.</b> Play the chorus. Sub and Bass needles near the middle, low-end width well to the left. Solo Sub: one controlled note, not rumble.</li>
<li><b>Resonances.</b> For each candidate, press <i>Solo</i> and listen. Cut only if it rings or booms; low ones may just be the key of the song.</li>
<li><b>Stereo.</b> Switch to Mono for one chorus. Nothing should vanish. Correlation stays above +0.3.</li>
<li><b>A/B with the reference</b> (loudness matched) in the same section. Note the biggest difference, fix that first.</li>
<li><b>Album check</b> once several songs are close: Album tab, fix the outliers.</li>
</ol>

<h2>Glossary</h2>
<p class="note">Measurements: hover any dotted-underlined label in the app to see these too.</p>
<dl class="glossary" id="glossary-terms"></dl>
<h4>Mixing terms</h4>
<dl class="glossary">
<dt>Mid / Side</dt><dd>Mid = what's the same in both speakers (centre). Side = what's different (stereo width).</dd>
<dt>Masking</dt><dd>A louder sound hiding a quieter one at similar frequencies. The cause of “I can't hear the bass under the guitars”.</dd>
<dt>Q</dt><dd>Width of an EQ bell. Q 0.7 ≈ 2 octaves wide (gentle), Q 4 ≈ 1/3 octave (narrow).</dd>
<dt>Dynamic EQ</dt><dd>An EQ band that only cuts when triggered. With a sidechain it cuts one instrument only while another plays.</dd>
<dt>HPF / LPF</dt><dd>High-pass (removes lows) / low-pass (removes highs) filter. The slope in dB/oct sets how steep it is.</dd>
</dl>

<h2>Panel guides</h2>
<div class="help-links"></div>`;

  const drawer = $('#help-drawer');
  function open(id) {
    const t = T[id];
    if (!t) return;
    $('#help-title').textContent = t.title;
    $('#help-body').innerHTML = t.html;
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
    $('#help-close').focus();
  }
  function close() { drawer.classList.remove('open'); drawer.setAttribute('aria-hidden', 'true'); }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-help]');
    if (b) { e.preventDefault(); e.stopPropagation(); open(b.dataset.help); return; }
    if (drawer.classList.contains('open') && !e.target.closest('#help-drawer')) close();
  });
  $('#help-close').addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

  document.addEventListener('jambi:admin', () => {
    const page = $('#help-page');
    page.innerHTML = WORKFLOW;
    const gl = $('#glossary-terms');
    if (gl && window.JAMBI.TERMS) window.JAMBI.TERMS.forEach((t) => {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = t.k + (t.alias && t.alias[0] && t.alias[0].toLowerCase() !== t.k.toLowerCase() ? ' / ' + t.alias[0] : '');
      dd.textContent = (t.name ? t.name + '. ' : '') + t.tip;
      gl.append(dt, dd);
    });
    const links = page.querySelector('.help-links');
    Object.entries(T).forEach(([id, t]) => links.append(A.h('button', { class: 'btn small', 'data-help': id, type: 'button', text: t.title })));
  });
  A.openHelp = open;
  void $$;
})();
