# MixHog plugin: developer notes

The companion VST3 for the master bus. The user guide lives on the site (Admin → Settings → Mix bus plugin). This file is about building and maintaining it.

## How it fits together

```
src/PluginProcessor.*   audio thread: measures what you hear, records the capture, plays the reference, A/B crossfade
src/Dsp.h               K-weighting, true peak, lock-free rings (ports of the site's JS)
src/Reference.*         decodes WAV/FLAC/AIFF/MP3, resamples to the host rate, sync or free playback
src/Link.*              settings file (%APPDATA%\MixHog, ~/.config/MixHog; copied from the old Jambi folder on first run), link code, read-only requests to the site
src/Loopback.*          standalone only: analyse what an output device plays (WASAPI loopback / PulseAudio monitor)
packaging/arch/         PKGBUILD for the Linux standalone (makepkg -si)
src/PluginEditor.*      the window: a WebView2 page plus the native functions it calls
ui/                     the plugin page (index.html, plugin.js, plugin.css)
test/main.cpp           headless check of the processor (not shipped)
installer/mixhog.iss     Inno Setup script
```

The page is not a copy of the site. At build time it bundles the site's own files from `prod-files/assets/`: `bands.js`, `report.js`, `live.js`, `analysis-worker.js` and `app.css`. That is why the plugin and the website show the same numbers and charts. Keep it that way: put shared logic in those files, not in `ui/plugin.js`.

The native side only supplies raw data, and the page does all the maths:
- calibrated FFT bin powers (8192-point Blackman, like the site's AnalyserNode)
- 100 ms loudness segments (like the site's AudioWorklet)
- the captured and reference audio, as files served to the page

## Releasing a new installer

The Windows build runs on GitHub **only when asked**, not on every push.

```
plugin/release.sh            # builds main on GitHub, waits, copies the .exe into prod-files/downloads/
```

The script refuses to run if you have unpushed commits, because GitHub builds what's on `origin`. The sftp watch uploads the installer, and Settings offers the newest `.exe`. Installers are git-ignored.

You can also start a build with `gh workflow run plugin.yml` or from the Actions tab, then download the artifact by hand.

- Bump `project(MixHogPlugin VERSION x.y.z)` in `CMakeLists.txt` for a real release. The version is in the installer's name.
- The workflow caches `plugin/build`, so after the first run only changed files recompile. LTO is off for the same reason.
- If a build behaves strangely, bump `win-build-v1` in the workflow to start from a clean cache.
- **When you change the site's analysis code or `app.css`, build a new installer**, or the plugin's copy will drift from the site.

## Arch Linux package (standalone + VST3)

```
cd plugin/packaging/arch && makepkg -si     # build and install; re-run after pulling to upgrade
sudo pacman -R mixhog                 # remove
```

It builds from this checkout (the site files in `prod-files/assets`), with `-DJAMBI_FORMATS='VST3;Standalone'`. The version comes from `CMakeLists.txt`. Installs `/usr/bin/mixhog`, a menu entry, an icon and `/usr/lib/vst3/MixHog.vst3`. It replaces the old `jambi-mixbus` package (same plug-in ID). Needs `libpulse` (pipewire-pulse provides the server), `webkit2gtk-4.1` and `gtk3`.

## Building locally (Linux, for development)

```
cmake -S plugin -B plugin/build -G Ninja -DCMAKE_BUILD_TYPE=Release
ninja -C plugin/build MixHog_Standalone        # needs webkit2gtk-4.1
```

- JUCE is taken from `plugin/.deps/JUCE` if it's there (git-ignored), otherwise CMake downloads it. To set up the local copy: `git clone --depth 1 --branch 9.0.6 https://github.com/juce-framework/JUCE plugin/.deps/JUCE`.
- `-DJAMBI_SITE_ASSETS=/path/to/assets` builds against a working copy of the site files instead of `prod-files/assets`. That's handy while testing site changes before they go live.
- Run the standalone from a terminal: page errors and a status line are printed as `[mixhog-ui] …`.
- `-DJAMBI_TESTS=ON`, then `plugin/build/JambiTest mix.wav ref.wav`. It checks that:
  - the capture is bit-exact
  - integrated loudness and true peak come out right from the live segments
  - spectrum calibration is right
  - the reference resamples and plays in sync.
- Browser preview of the page: serve `plugin/ui/` with the site assets next to it. Without the plugin, `plugin.js` runs a mock backend with synthetic meters and fetches `capture.*` and `ref.*` from the server.

## Standalone monitor source

The standalone's Settings has **Monitor source**: the audio input (JUCE's audio settings) or an output device. With an output picked, `Loopback` captures what that device plays and feeds `JambiProcessor::feedExternal()` on its own thread. `processBlock` then just outputs silence, and measurement and capture run on the loopback thread instead. `measLock` (a SpinLock) guards the switch-over; the audio thread only ever try-locks it.

- Windows: WASAPI shared-mode loopback on a render endpoint. It delivers nothing while nothing plays, so the thread fills gaps with silence to let the meters fall.
- Linux: `pa_simple` record stream on the sink's `.monitor` source at 48 kHz (`@DEFAULT_MONITOR@` for the default output).
- The choice is saved as `monitorSource` in the settings file and reconnects on launch. Nothing saved = "default" (the standalone starts on the system output); choosing Audio input saves `input`. While an output is monitored the audio device's input is closed (`useDeviceInput`), so the mic isn't held open.
- Linux: `WEBKIT_DISABLE_DMABUF_RENDERER=1` is set before the web view starts (blank white window otherwise on some XWayland setups).
- Linux "default" prefers `easyeffects_sink` when it exists, so the analysis is before the user's headphone EQ.
- **Linux routing (solo / mono / side while monitoring):** `JambiProcessor::updateRouting()` calls `Loopback::setRouting()`. It loads a `module-null-sink` called `jambi_solo`, switches the capture to `jambi_solo.monitor`, opens a playback stream back into the monitored sink, then rewires the graph with `pw-link` (`PwLinks`). If something reads the monitored sink (EasyEffects' sink feeding its first filter) it **inserts**: sink monitor -> Jambi -> `jambi_solo` -> `jambi_solo` monitor -> that reader, so every app EasyEffects processes is soloed. Otherwise (a real device) it relinks the apps' outputs to `jambi_solo`. Don't move or relink app streams on an EasyEffects system: EasyEffects moves them back and WirePlumber relinks them to their target (solo flickers on and off). The Pulse stream move is only the fallback without `pw-link`. Silent tests: `route_test.sh` / `insert_test.sh` patterns (null sink as home, pw-play into it, parec as the reader). A `Router` thread adopts new streams every second. Turning it off moves them back and unloads the sink; a leftover `jambi_solo` from a crash is cleaned up on the next start. Adds ~40 ms latency while on.
- Windows can't route without a virtual audio driver, so the Windows standalone hides band solo and greys out listen modes while monitoring an output.
- **Match to target** (band match preview): `jambi::MatchEq` (Dsp.h) runs the bells `J.matchEq()` fits in the page, on the output only, before band solo. Native `setMatch(gains[30], q, levelDb)`; no gains = off. On the Linux standalone it routes the monitored output like solo; on Windows it's greyed out with solo while monitoring an output. Check: `JambiTest --match case.txt` (gains, Q, level, then `freq expectedDb` lines from the site's maths).
- Silent routing test (nothing reaches the speakers):
  ```
  pactl load-module module-null-sink sink_name=jambi_test_home      # note the module id
  pw-play --target=jambi_test_home mix.wav &                          # check pactl: it must be on jambi_test_home
  plugin/build/JambiTest --route jambi_test_home.monitor 5            # pactl list sink-inputs meanwhile: pw-play on jambi_solo
  kill %1; pactl unload-module <id>                                   # stop pw-play first, or it moves to your speakers
  ```
- Testing on Linux without playing anything out loud: `pactl load-module module-null-sink sink_name=jambi_test`, put `monitorSource=jambi_test.monitor` in the settings, `pw-play --target=jambi_test file.wav`, then `pactl unload-module <id>`. Stop `pw-play` before unloading the sink, or PipeWire moves the stream to your speakers.

## Ideas for later

- **Frequency overlap** (replaces the site's old Stems tab): a lightweight "send" instance on each track or bus streams its band energy to the master instance, which shows overlap/masking live. The masking model (`stemFrames` + `clash` in `analysis-worker.js`) is already bundled and ready to reuse.

## Things to know

- **Not code-signed.** Windows SmartScreen warns on first run ("More info → Run anyway"). Signing needs a paid certificate.
- **WebView2** is part of Windows 10/11 (the Evergreen runtime), so nothing extra to install. Its cache lives in `%APPDATA%\MixHog\WebView2`, because a plugin can't write next to the DAW's exe.
- **Settings file:** `%APPDATA%\MixHog\MixHog.settings` (Linux: `~/.config/MixHog/MixHog.settings`). It holds the UI settings, window size and link token. Site references are cached in `%APPDATA%\Jambi\refs`. Per-project state lives in the Studio One project: the reference file path, sync mode and offset, the album slot and the last capture's summary.
- **Capture** is real-time. It records only while the DAW plays (or between Start and Stop in the standalone app), up to 20 minutes. If the UI thread falls behind for more than about 10 seconds, the status shows "gaps".
- **Link security:** the token is 48 hex characters and the site stores only its SHA-256. With it the plugin can only make GET requests to the admin API: tracks, analyses, refs and `ref.php`. Making a new code on the site revokes the old one.
- **Licence:** JUCE 9 is used under the AGPLv3, which is fine for the planned free, open-source release. A closed-source release would need a JUCE licence. The VST3 SDK is MIT.
- **Mac:** not built, because notarisation needs a $99/yr Apple developer account. A Linux build works for development; a Linux release can come later.

## Overlap tab (sidechain)

The plugin has an optional stereo **sidechain** input. It's off until the host routes something to it, and the standalone never uses it. `processBlock` reads the main bus through `getBusBuffer` (with a sidechain attached, the buffer has more inputs than outputs).

While the sidechain is enabled, A (the main input, mono sum, before the A/B switch) and B (the sidechain, mono sum) go into `ovA` / `ovB`. `frame(…, withOverlap)` sends their calibrated bin powers plus `sc { connected, level }`, only while the Overlap tab is open. The output is always A, untouched.

The page side is `ui/overlap.js` (`JAMBI.makeOverlap`). It keeps the roles and band overrides per instance in the project state (`P.overlap`). The tab is hidden in the standalone.

Routing:
- **Studio One:** the plug-in's Side-Chain button, or a send whose destination is the plug-in.
- **Reaper:** a send to the A track's channels 3/4, with the track set to 4 channels; the pins map 3/4 to the sidechain.

Headless test: `JambiTest --overlap`.

