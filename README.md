<p align="center"><img src="brand/mixhog-icon-180.png" width="96" alt="MixHog"></p>

# MixHog

**A free, open-source mix and master analyzer: a web app plus a VST3 plugin.** Try it at **[mixhog.app](https://mixhog.app)**.

Upload your bounces or play them live, and MixHog tells you, in plain English, how your mix compares with a genre target or with reference tracks you love. It also checks whether the songs on an album or EP sit together. The plugin runs the same analysis on your master bus inside the DAW.

No paid tiers, no ads, nothing for sale. Your audio stays in your browser unless you choose otherwise.

![Live EQ against a genre target](prod-files/assets/img/features/web-live-eq.webp)

## What it does

**Web app** (Chrome, Edge, Firefox)
- **Live EQ** at up to 1/24 octave against a genre target or a reference, plus mid/side, a vectorscope, correlation and low-end meters.
- **Loudness:** BS.1770-4 LUFS (momentary, short-term, integrated), true peak, LRA, PLR, clipping and per-platform streaming gain.
- **Full-track report:** tonal balance, resonances, a spectrogram with a loudness curve, and plain-English findings. Each bounce is saved, so you can see what changed since the last one.
- **Reference A/B**, loudness-matched.
- **Compare** any two files, and an **Album** view to check that loudness and tone match across a whole record.
- **28 genre targets**, from rock and metal to pop, hip-hop, electronic, country, jazz and classical.

**Plugin** (VST3 + standalone, Windows and Linux)
- The same meters and live EQ on your master bus. It shares its analysis code with the site, so the numbers match.
- **Capture:** play the song in your DAW and get the full report without exporting anything.
- **Reference A/B** synced to the song position, band solo, and mono/side listening.
- **Overlap:** put it on one bus, sidechain another, and see where they fight, with cut suggestions.
- The standalone can monitor any output device, so you can analyse whatever your computer is playing.

| | |
|---|---|
| ![Report findings](prod-files/assets/img/features/web-report-findings.webp) | ![Album tone](prod-files/assets/img/features/web-album-tone.webp) |
| ![Plugin meters](prod-files/assets/img/features/vst-meters.webp) | ![Plugin overlap](prod-files/assets/img/features/vst-overlap.webp) |

## Get it

- **Web app:** just use [mixhog.app](https://mixhog.app). Make a free account, or use it without one.
- **Windows plugin:** download the installer from [mixhog.app](https://mixhog.app).
- **Arch Linux:** `cd plugin/packaging/arch && makepkg -si` (standalone + VST3 in `/usr/lib/vst3`).
- **Mac and AAX:** not yet. If the project gets enough support, they will follow.

## Repository layout

```
prod-files/        the web app's web root (PHP 8 + MySQL, plain JavaScript, no build step)
  assets/js/       bands.js, report.js, live.js, analysis-worker.js are shared with the plugin
  api/             PHP endpoints
schema.sql         database tables for a fresh install
migrations/        upgrades for an existing database, in order
plugin/            the JUCE VST3 + standalone (developer notes in plugin/README.md)
brand/             logo and icons (not covered by the code licence, see TRADEMARK.md)
```

## Building the plugin

```
cmake -S plugin -B plugin/build -G Ninja -DCMAKE_BUILD_TYPE=Release
ninja -C plugin/build MixHog_VST3 MixHog_Standalone
```

CMake downloads JUCE if it isn't in `plugin/.deps/JUCE`. On Linux you need `webkit2gtk-4.1`, `gtk3` and `libpulse`. The Windows installer is built by the GitHub Actions workflow in `.github/workflows/plugin.yml`. More in [plugin/README.md](plugin/README.md).

## Running the web app yourself

You need PHP 8 with `pdo_mysql`, and MySQL or MariaDB.

1. Create a database and import `schema.sql`.
2. Copy `prod-files/private/config.sample.php` to `config.php` in the same folder and fill in the database details. It's safer to move the private folder above the web root as `mixhog-private/`, and the API looks there first.
3. Serve `prod-files/` as the web root. Apache or LiteSpeed reads the included `.htaccess` files; on nginx you need equivalent rules to block `private/` and `uploads/`.
4. Open `/api/setup.php` once to create the admin account. The page disables itself afterwards.

For a quick local try: `php -d extension=pdo_mysql -S 127.0.0.1:8080` inside `prod-files/`. Without an account, the app also runs fully in the browser ("local mode"), with the audio kept in IndexedDB.

## Contributing

Bug reports, curve measurements and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md), or come and chat on [Discord](https://discord.gg/X7Xr9yFtqZ). If MixHog helps you, you can [leave a tip](https://ko-fi.com/jambi33). It's never required.

## Licence

The code is licensed under the [GNU AGPLv3](LICENSE). If you run a changed version as a public website, you must offer its source to its users. The MixHog name and logo are not covered by the licence: see [TRADEMARK.md](TRADEMARK.md). Fonts are under the SIL Open Font License (`prod-files/assets/fonts/`). The plugin uses [JUCE](https://juce.com) under the AGPLv3.
