<?php
// Page shell. PHP picks the site and fills in the link-preview (Open Graph) tags so
// Discord/iMessage embeds show the right title and cover. Everything else is rendered by
// assets/js/app.js (+ site.js for the landing page and the published projects list).
//   jambi.co.uk      album site: the featured project's player, nothing else
//   mixhog.app       the app: landing page, the tools (published pages ?project=N still open; no list since 2026-12-07)
$cfg = [];
foreach ([dirname(__DIR__) . '/mixhog-private', dirname(__DIR__) . '/jambi-private', __DIR__ . '/private'] as $dir) {
    if (is_file($dir . '/config.php')) {
        $cfg = require $dir . '/config.php';
        break;
    }
}
$hostName = strtolower(preg_replace('/:\d+$/', '', (string)($_SERVER['HTTP_HOST'] ?? '')));
$site = in_array($hostName, (array)($cfg['album_hosts'] ?? ['jambi.co.uk', 'www.jambi.co.uk']), true) ? 'album' : 'app';
$appUrl = rtrim((string)($cfg['app_url'] ?? 'https://mixhog.app'), '/');
$tipUrl = (string)($cfg['tip_url'] ?? 'https://ko-fi.com/jambi33'); // the tip jar (config tip_url overrides; '' hides it)
$appName = 'MixHog';
$projectId = $site === 'app' ? (int)($_GET['project'] ?? 0) : 0;

$meta = ['artist' => 'Jambi', 'album' => 'Bedrock', 'cover' => null, 'release' => false, 'found' => false];
try {
    if ($cfg) {
        $c = $cfg['db'];
        $pdo = new PDO(sprintf('mysql:host=%s;dbname=%s;charset=%s', $c['host'], $c['name'], $c['charset'] ?? 'utf8mb4'), $c['user'], $c['pass'], [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 3,
        ]);
        if ($site === 'album') {
            // the featured project (what jambi.co.uk plays)
            $stmt = $pdo->query("SELECT p.artist, p.title, p.cover, p.release_mode FROM projects p
                                 JOIN settings s ON s.name = 'featured_project' AND p.id = s.value");
        } else {
            // a published project's page (private ones get the app's own preview)
            $stmt = $pdo->prepare("SELECT artist, title, cover, release_mode FROM projects WHERE id = ? AND visibility = 'published'");
            $stmt->execute([$projectId]);
        }
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if ($row) {
            $meta = ['artist' => $row['artist'], 'album' => $row['title'], 'found' => true,
                     'cover' => $row['cover'] !== '' ? 'uploads/cover/' . rawurlencode($row['cover']) : null,
                     'release' => $row['release_mode'] === '1' || $row['release_mode'] === 1];
        }
    }
} catch (Throwable $e) {
    error_log('[mixhog] index meta: ' . $e->getMessage());
}
$host = preg_replace('/[^A-Za-z0-9.\-:]/', '', $_SERVER['HTTP_HOST'] ?? 'mixhog.app');
$base = 'https://' . $host . '/';
$landing = $site === 'app' && !$meta['found'];   // the app's own page (landing / tools), not a project page
if ($landing) {
    $title = 'MixHog: free, open-source mix and master analyzer';
    $desc = 'Free, open-source mix and master analyzer: live EQ against genre targets, LUFS loudness, plain-English reports, reference A/B, album consistency and a free VST3 plugin for Windows and Linux.';
    $meta['cover'] = null;
} else {
    $title = ($meta['artist'] !== '' ? $meta['artist'] . ' - ' : '') . $meta['album'];
    $desc = 'Listen to ' . $title . '.';
}
$e = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
// first paint, before app.js decides: no login cookie on the app = the landing page (no player flash)
// ?local / ?project=L3: a project stored in the browser (local-store.js); app.js decides
$local = $site === 'app' && (isset($_GET['local']) || preg_match('/^L\d+$/', (string)($_GET['project'] ?? '')));
$view = $local ? 'pending' : ($site === 'album' || $projectId > 0 ? 'player'
    : (empty($_COOKIE['mixhog_session']) ? 'landing' : 'pending'));
header('Cache-Control: no-cache');
?><!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<?php
  // link previews (Discord, Reddit, iMessage…) and search: the app's own card, or a project page's cover
  $siteBase = $site === 'app' ? $appUrl . '/' : $base;
  $canonical = $site === 'app' ? ($projectId > 0 && $meta['found'] ? $appUrl . '/?project=' . $projectId : $appUrl . '/') : $base;
  $ogImage = $meta['cover'] ? $siteBase . $meta['cover'] : $appUrl . '/assets/img/og/mixhog-og.png?v=1';
  $ogAlt = $meta['cover'] ? $title . ' cover' : 'MixHog: free, open-source mix and master analyzer. Web app and VST3 plugin for Windows and Linux.';
?>
  <title><?= $e($title) ?></title>
  <meta name="description" content="<?= $e($desc) ?>">
  <link rel="canonical" href="<?= $e($canonical) ?>">
  <meta name="theme-color" content="#0a0e0f">
  <meta property="og:site_name" content="<?= $site === 'app' ? 'MixHog' : $e($meta['artist'] ?: 'Jambi') ?>">
  <meta property="og:type" content="<?= $landing ? 'website' : 'music.album' ?>">
  <meta property="og:title" content="<?= $e($title) ?>">
  <meta property="og:description" content="<?= $e($desc) ?>">
  <meta property="og:url" content="<?= $e($canonical) ?>">
  <meta property="og:image" content="<?= $e($ogImage) ?>">
<?php if (!$meta['cover']): ?>
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
<?php endif; ?>
  <meta property="og:image:alt" content="<?= $e($ogAlt) ?>">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="<?= $e($title) ?>">
  <meta name="twitter:description" content="<?= $e($desc) ?>">
  <meta name="twitter:image" content="<?= $e($ogImage) ?>">
<?php if ($landing): ?>
  <script type="application/ld+json"><?= json_encode([
      '@context' => 'https://schema.org',
      '@type' => 'SoftwareApplication',
      'name' => 'MixHog',
      'url' => $appUrl . '/',
      'description' => $desc,
      'image' => $appUrl . '/assets/img/og/mixhog-og.png',
      'applicationCategory' => 'MultimediaApplication',
      'applicationSubCategory' => 'Audio analysis',
      'operatingSystem' => 'Web browser (Chrome, Edge, Firefox), Windows, Linux',
      'offers' => ['@type' => 'Offer', 'price' => '0', 'priceCurrency' => 'GBP'],
      'isAccessibleForFree' => true,
      'license' => 'https://www.gnu.org/licenses/agpl-3.0.html',
      'sameAs' => ['https://github.com/jamesbates33/mixhog', 'https://discord.gg/X7Xr9yFtqZ'],
  ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG) ?></script>
<?php endif; ?>
<?php if ($site === 'app'): ?>
  <link rel="icon" href="assets/img/brand/mixhog-icon.svg?v=1" type="image/svg+xml">
  <link rel="icon" href="assets/img/brand/favicon.ico?v=1" sizes="48x48">
  <link rel="apple-touch-icon" href="assets/img/brand/mixhog-icon-180.png?v=1">
<?php else: ?>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%230a0e0f'/%3E%3Cg fill='%232dd4bf'%3E%3Crect x='6' y='14' width='4' height='12' rx='1'/%3E%3Crect x='14' y='6' width='4' height='20' rx='1'/%3E%3Crect x='22' y='10' width='4' height='16' rx='1'/%3E%3C/g%3E%3C/svg%3E">
<?php endif; ?>
  <link rel="stylesheet" href="assets/css/fonts.css?v=37">
  <link rel="stylesheet" href="assets/css/app.css?v=52">
</head>
<body data-site="<?= $e($site) ?>" data-view="<?= $e($view) ?>" data-app-url="<?= $e($appUrl) ?>" data-contact="<?= $e($cfg['contact_email'] ?? 'mail@mixhog.app') ?>" data-turnstile="<?= $e($cfg['turnstile_site_key'] ?? '') ?>">

<div class="admin-bar" id="admin-bar" hidden>
  <span id="bar-text"></span>
  <span class="storage-meter" id="storage-meter" hidden><i><b></b></i><span></span></span>
  <span class="bar-btns">
    <select class="text-in bar-select" id="project-select" aria-label="Project" hidden></select>
    <button class="btn small" id="account-btn" type="button">Account</button>
    <button class="btn small" id="logout-btn" type="button">Log out</button>
  </span>
</div>

<!-- the app's header for visitors (site.js); members have the account bar instead -->
<header class="site-nav" id="site-nav"<?= $site === 'app' && !$local && empty($_COOKIE['mixhog_session']) ? '' : ' hidden' ?>>
  <a class="brand" href="./"><img src="assets/img/brand/mixhog-mark.svg?v=1" alt="" width="36" height="26"><?= $e($appName) ?> <small>beta</small></a>
  <nav>
    <button class="btn small" type="button" data-open="login">Log in</button>
  </nav>
</header>

<main class="wrap">
  <!-- the app for visitors (site.js) -->
  <section class="landing" id="landing"<?= $view === 'landing' ? '' : ' hidden' ?>>
    <img class="landing-logo" src="assets/img/brand/mixhog-icon.svg?v=1" alt="" width="132" height="132">
    <p class="artist">Free · Beta</p>
    <h1><?= $e($appName) ?></h1>
    <p class="tagline">Mix and master analyzer</p>
    <div class="landing-panel">
      <p class="lead">See what your mix is doing and whether your album hangs together. Live EQ against genre targets and your own references, loudness and true peak, full reports in plain language, album comparisons, and a plugin for your DAW.</p>
      <div class="row landing-btns">
        <a class="btn primary" href="?local" id="start-local">Start free, no account needed</a>
        <button class="btn" type="button" data-open="signup">Sign up free</button>
      </div>
      <p class="hint landing-local">No account: everything stays in this browser. A free account adds a login and links the plugin.</p>
    </div>
  </section>

  <!-- landing: free and private, how it works, the downloads, Discord and tips (site.js shows these with #features) -->
  <section class="lp-section lp-free" id="lp-free" aria-labelledby="free-title"<?= $view === 'landing' ? '' : ' hidden' ?>>
    <h2 class="lp-title" id="free-title">Free, open source, no catch</h2>
    <p class="lp-lead">I made MixHog to mix my own album, and it helped so much that I wanted to share it. Every feature is free: no trial, no ads, no locked features and nothing to upgrade to.</p>
    <div class="lp-cols">
      <div class="lp-card">
        <div class="lp-card-head"><span class="fg-tag">Your files stay yours</span></div>
        <ul class="lp-list">
          <li>Projects and audio are kept in your browser. Nothing is uploaded</li>
          <li>All the analysis runs on your own computer</li>
          <li>No account needed</li>
          <li>No ads, no tracking cookies, nothing sold. Just anonymous daily usage counts</li>
        </ul>
      </div>
      <div class="lp-card">
        <div class="lp-card-head"><span class="fg-tag">Everything included</span></div>
        <ul class="lp-list">
          <li>Live EQ against genre targets and your own references, loudness and true peak</li>
          <li>Full reports in plain language, and the album view</li>
          <li>The VST3 plugin and standalone app, with every feature</li>
          <li>An optional free account links the plugin to your projects</li>
          <li>Open source: the code is on <a href="https://github.com/jamesbates33/mixhog" target="_blank" rel="noopener">GitHub</a></li>
        </ul>
      </div>
    </div>
  </section>

  <section class="lp-section lp-how" id="lp-how" aria-labelledby="how-title"<?= $view === 'landing' ? '' : ' hidden' ?>>
    <h2 class="lp-title" id="how-title">How it works</h2>
    <ol class="lp-steps">
      <li><b>Start a project</b><span>Open the app and name your album, EP or single. It's kept in this browser, so keep your bounces too.</span></li>
      <li><b>Add your bounces</b><span>Drop in WAVs, FLACs or MP3s. Everything is analysed on your own computer.</span></li>
      <li><b>Compare</b><span>Pick a genre target or add a reference track. Play a song for the live EQ, or open the full report and the album view.</span></li>
      <li><b>Mix with the plugin</b><span>Put MixHog last on your master bus for the same numbers while you work, or run the standalone app on anything your computer plays. A free account links it to your album.</span></li>
    </ol>
  </section>

  <!-- landing page: what the web app, plugin and standalone do (site.js shows it; screenshots in assets/img/features) -->
  <section class="features" id="features" aria-labelledby="features-title"<?= $view === 'landing' ? '' : ' hidden' ?>>
    <div class="features-intro">
      <h2 class="features-title" id="features-title">What's inside</h2>
      <p class="features-lead">One way of measuring, in three places: the web app for your bounces, a plugin on your master bus, and a standalone app for anything your computer plays. All screenshots are of the same desert rock mix.</p>
    </div>

    <div class="feature-group">
      <div class="fg-head"><span class="fg-tag">Web app</span><span class="fg-where">in your browser</span></div>

      <article class="feature">
        <div class="f-text">
          <h3>Live EQ against your genre</h3>
          <p>Play a bounce and watch every band against a genre target or one of your own reference tracks, with a tolerance band so you can see what is actually off.</p>
          <ul>
            <li>Targets from rock and metal to pop, hip-hop, electronic, country, jazz and classical</li>
            <li>Solo a band, listen in mono or side only</li>
            <li>Reference A/B, loudness-matched</li>
            <li>Loudness, true peak and low-end meters as it plays</li>
          </ul>
        </div>
        <button class="f-shot" type="button" data-full="assets/img/features/web-live-eq.webp" aria-label="Enlarge: live EQ against the desert rock target">
          <img src="assets/img/features/web-live-eq.webp" width="900" height="395" loading="lazy" alt="The player's live EQ with a desert rock target curve and a four-second average line">
        </button>
      </article>

      <article class="feature">
        <div class="f-text">
          <h3>Does the album hang together?</h3>
          <p>Every track on one chart and in one table, so the song that sounds out of place stands out before your listeners notice it.</p>
          <ul>
            <li>Overlay any tracks' tonal balance against the target, or see each one's difference from the album average</li>
            <li>Loudness, true peak and tone per track, with the outliers highlighted</li>
            <li>Album notes: which track is too loud, too bright or light on sub, compared with the rest</li>
          </ul>
        </div>
        <button class="f-shot" type="button" data-full="assets/img/features/web-album-tone.webp" aria-label="Enlarge: album tone with three tracks overlaid">
          <img src="assets/img/features/web-album-tone.webp" width="1200" height="436" loading="lazy" alt="Album tone chart: three tracks from the album overlaid against the target curve">
        </button>
      </article>

      <article class="feature">
        <div class="f-text">
          <h3>Full-track reports in plain language</h3>
          <p>Analyse a whole track and get the numbers that matter for release, then findings that say what is wrong and what to try.</p>
          <ul>
            <li>Integrated and short-term LUFS, true peak, loudness range, PLR</li>
            <li>What Spotify, YouTube and Apple Music will do to your level</li>
            <li>Clipping, resonances and bands that sit outside the target</li>
          </ul>
        </div>
        <button class="f-shot" type="button" data-full="assets/img/features/web-report-findings.webp" aria-label="Enlarge: report loudness figures and findings">
          <img src="assets/img/features/web-report-findings.webp" width="900" height="415" loading="lazy" alt="Report tiles for loudness, true peak and clipping, above a list of findings">
        </button>
      </article>

      <article class="feature">
        <div class="f-text">
          <h3>See the whole mix at once</h3>
          <p>Tonal balance against the target, mid and side, and a spectrogram of the full track with short-term loudness underneath. Click anywhere on it to jump there.</p>
          <ul>
            <li>Compare bounces of the same song side by side</li>
          </ul>
        </div>
        <button class="f-shot" type="button" data-full="assets/img/features/web-report-charts.webp" aria-label="Enlarge: tonal balance, mid/side and spectrogram">
          <img src="assets/img/features/web-report-charts.webp" width="900" height="635" loading="lazy" alt="Tonal balance and mid/side charts above a full-track spectrogram and loudness line">
        </button>
      </article>

      <article class="feature f-plain">
        <div class="f-text">
          <h3>Your projects stay private</h3>
          <p>Albums and EPs with their running order and bounce history, kept in your browser. WAVs become lossless FLAC as you add them, at about half the size. Nothing is uploaded unless you choose to.</p>
        </div>
      </article>
    </div>

    <div class="feature-group">
      <div class="fg-head"><span class="fg-tag">Plugin</span><span class="fg-where">VST3 · Windows · Linux coming soon</span></div>

      <article class="feature">
        <div class="f-text">
          <h3>The same analysis on your master bus</h3>
          <p>Put it last on the master in your DAW and see the mix as you work, measured exactly like the website.</p>
          <ul>
            <li>Reference A/B that follows your song position</li>
            <li>Capture a pass and get the full report without exporting</li>
            <li>Link it to a free account to compare your mix with the rest of your album</li>
          </ul>
        </div>
        <button class="f-shot" type="button" data-full="assets/img/features/vst-meters.webp" aria-label="Enlarge: the plugin's analyser and meters">
          <img src="assets/img/features/vst-meters.webp" width="1200" height="520" loading="lazy" alt="The Mix Bus plugin: EQ against the desert rock target, loudness, stereo scope and low-end meters">
        </button>
      </article>

      <article class="feature">
        <div class="f-text">
          <h3>Overlap: where two parts fight</h3>
          <p>Find what's hogging the mix. Put the plugin on one bus and send another to its sidechain, say bass and guitars. It shows where they clash, which part should own each range, and where to cut.</p>
          <ul>
            <li>Both spectra, with the clashes shaded</li>
            <li>Per-band overlap and a clash-over-time view</li>
            <li>Cut suggestions you can drop into an EQ</li>
          </ul>
        </div>
        <button class="f-shot" type="button" data-full="assets/img/features/vst-overlap.webp" aria-label="Enlarge: the Overlap tab">
          <img src="assets/img/features/vst-overlap.webp" width="1200" height="508" loading="lazy" alt="The Overlap tab: bass and guitar spectra, overlap per band and a cut suggestion">
        </button>
      </article>
    </div>

    <div class="feature-group">
      <div class="fg-head"><span class="fg-tag">Standalone</span><span class="fg-where">Windows · Linux coming soon</span></div>

      <article class="feature">
        <div class="f-text">
          <h3>Analyse anything your computer plays</h3>
          <p>Pick an output and the app measures whatever is playing on it: a reference on Spotify, a video, your DAW. No plugin or routing needed.</p>
          <ul>
            <li>Same meters, report and targets as the plugin</li>
            <li>On Linux, band solo and mono/side work on the system audio too</li>
          </ul>
        </div>
        <button class="f-shot" type="button" data-full="assets/img/features/standalone-monitor.webp" aria-label="Enlarge: the standalone app monitoring the speakers">
          <img src="assets/img/features/standalone-monitor.webp" width="1200" height="363" loading="lazy" alt="The standalone app analysing the speaker output against the desert rock target">
        </button>
      </article>
    </div>

    <!-- hidden until the progress tracker is open to everyone (it's admin-only) -->
    <div class="feature-group" hidden>
      <div class="fg-head"><span class="fg-tag">Progress tracker</span><span class="fg-soon">Coming soon</span></div>

      <article class="feature">
        <div class="f-text">
          <h3>Know what's left to record</h3>
          <p>Lay out each song's structure, add the parts, and tick them off section by section. Notes on any part, section or cell, and a separate board for mix notes.</p>
          <ul>
            <li>Mark a part as not in a section, or tick a whole row or column</li>
            <li>Songs grouped into projects, with progress at a glance</li>
          </ul>
        </div>
        <button class="f-shot" type="button" data-full="assets/img/features/progress-grid.webp" aria-label="Enlarge: the progress tracker's song grid">
          <img src="assets/img/features/progress-grid.webp" width="790" height="590" loading="lazy" alt="A song's sections against its parts, with finished parts ticked">
        </button>
      </article>
    </div>
  </section>

  <section class="lp-section lp-get" id="lp-get" aria-labelledby="get-title"<?= $view === 'landing' ? '' : ' hidden' ?>>
    <h2 class="lp-title" id="get-title">Get the plugin</h2>
    <p class="lp-lead">VST3 plugin and standalone app in one installer. Free, no account or licence key.</p>
    <div class="lp-cols">
      <div class="lp-card">
        <div class="lp-card-head"><span class="fg-tag">Windows</span><span class="lp-dim">10 and 11, 64-bit</span></div>
        <p class="lp-text">Installs the VST3 (for Studio One, Reaper, Cubase, Ableton Live, FL Studio and other VST3 hosts) and the standalone app.</p>
        <div class="row" style="align-items:center;gap:12px">
          <a class="btn primary" id="lp-dl" href="#" hidden>Download for Windows</a>
          <span class="hint" id="lp-dl-info" style="margin:0"></span>
        </div>
        <p class="hint lp-note">The installer isn't code-signed yet, so Windows may say "Windows protected your PC". Click <b>More info</b>, then <b>Run anyway</b>.</p>
      </div>
      <div class="lp-card">
        <div class="lp-card-head"><span class="fg-tag">Linux</span><span class="fg-soon">Coming soon</span></div>
        <p class="lp-text">VST3 and standalone, tested on Arch Linux in Reaper. You can build it now from the source on <a href="https://github.com/jamesbates33/mixhog" target="_blank" rel="noopener">GitHub</a> (an Arch package is included).</p>
      </div>
    </div>
  </section>


  <section class="lp-section lp-faq" id="lp-faq" aria-labelledby="faq-title"<?= $view === 'landing' ? '' : ' hidden' ?>>
    <h2 class="lp-title" id="faq-title">Questions</h2>
    <div class="faq">
      <details><summary>Is it really free? What's the catch?</summary>
        <p>Every feature of the web app, the plugin and the standalone app is free, with no trial, no ads and nothing to upgrade to. There's no catch: I built it to mix my own album and I'm sharing it. There's a tip jar if you'd like to help with the hosting, but you never have to.</p></details>
      <details><summary>Does it upload my music?</summary>
        <p>No. Your projects and audio stay in your browser, and all the analysis runs on your own computer. A free account keeps your project names, track details and analyses on our server, so you can log in and link the plugin, but your audio still stays in your browser.</p></details>
      <details><summary>Could I lose my projects?</summary>
        <p>Your browser keeps them until you clear this site's data (cookies and site data), or the disk gets nearly full. Keep your bounces as you normally would: adding them again rebuilds the analysis.</p></details>
      <details><summary>Which DAWs does the plugin work in?</summary>
        <p>Any VST3 host on Windows, such as Studio One, Reaper, Cubase, Ableton Live and FL Studio. The standalone app needs no DAW: it measures whatever your computer is playing.</p></details>
      <details><summary>What about Mac and Pro Tools?</summary>
        <p>Not yet. Windows comes first, with Linux close behind. If the plugin gets enough attention and support, a Mac version and an AAX plugin for Pro Tools will follow.</p></details>
      <details><summary>Is it open source?</summary>
        <p>Yes. The plugin is built with JUCE under the AGPLv3, and all the code for the plugin and the web app is on <a href="https://github.com/jamesbates33/mixhog" target="_blank" rel="noopener">GitHub</a> under the AGPLv3 too.</p></details>
    </div>
  </section>

  <section class="lp-section lp-community" id="lp-community" aria-labelledby="community-title"<?= $view === 'landing' ? '' : ' hidden' ?>>
    <div class="lp-card lp-discord">
      <div>
        <h2 class="lp-title" id="community-title">Join the Discord</h2>
        <p class="lp-text">Bug reports, ideas and mix talk. Post a mix and get feedback.</p>
      </div>
      <a class="btn primary" href="https://discord.gg/X7Xr9yFtqZ" target="_blank" rel="noopener">Join the Discord</a>
    </div>
<?php if ($tipUrl !== ''): ?>
    <div class="lp-card lp-discord">
      <div>
        <h2 class="lp-title">Support MixHog</h2>
        <p class="lp-text">It's free and it stays free. If it helps your mixes, a tip helps pay for the hosting and the time to keep improving it. Entirely optional.</p>
      </div>
      <a class="btn" href="<?= $e($tipUrl) ?>" target="_blank" rel="noopener">Leave a tip</a>
    </div>
<?php endif; ?>
  </section>

  <dialog class="shot-dialog" id="shot-dialog" aria-label="Screenshot">
    <form method="dialog"><button class="shot-close" aria-label="Close">×</button></form>
    <img id="shot-img" alt="">
  </dialog>

  <!-- the player: hidden until app.js switches to it (visitors and crawlers get only the landing page);
       a project page's own title is filled in here so its first paint isn't empty -->
  <header class="album-head" hidden>
    <img class="cover" id="cover" alt="" hidden>
    <p class="artist" id="artist-name"><?= $view === 'player' ? $e($meta['artist']) : '' ?></p>
    <h1 id="album-title"><?= $view === 'player' ? $e($meta['album']) : '' ?></h1>
    <p class="sub" id="album-sub">&nbsp;</p>
  </header>

  <section class="card player" aria-label="Player" hidden>
    <div class="now">
      <div class="now-title" id="now-title">Pick a track</div>
      <div class="now-meta" id="now-meta"></div>
    </div>
    <div class="eq-wrap"><canvas class="eq" id="eq" aria-label="Real-time graphic EQ"></canvas><button class="help-btn on-eq" data-help="eq" aria-label="Help: graphic EQ" hidden>?</button></div>
    <div class="seek-row">
      <span class="mono" id="t-cur">0:00</span>
      <div class="wave-wrap">
        <canvas class="wave" id="wave" aria-hidden="true"></canvas>
        <input type="range" id="seek" min="0" max="1000" value="0" step="1" aria-label="Seek">
      </div>
      <span class="mono" id="t-dur">0:00</span>
    </div>
    <div class="controls">
      <div class="transport">
        <button class="icon-btn" id="prev-btn" aria-label="Previous"><svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zM9.5 12 18 6v12z"/></svg></button>
        <button class="icon-btn play-btn" id="play-btn" aria-label="Play"><svg viewBox="0 0 24 24"><path id="play-icon" d="M8 5v14l11-7z"/></svg></button>
        <button class="icon-btn" id="next-btn" aria-label="Next"><svg viewBox="0 0 24 24"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg></button>
      </div>
      <button class="btn small ghost" id="lyrics-btn" hidden aria-expanded="false">Lyrics</button>
      <div class="volume">
        <svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4z"/></svg>
        <input type="range" id="volume" min="0" max="100" value="85" aria-label="Volume">
      </div>
    </div>
    <div class="lyrics" id="lyrics" hidden></div>
  </section>

  <section class="card tracklist" aria-label="Tracks" hidden>
    <ol id="track-list"></ol>
    <!-- owners: collapse the list to the playing track, so the EQ sits next to the tools -->
    <button class="tl-toggle" id="tl-toggle" type="button" hidden></button>
  </section>

  <!-- ============================================================ ADMIN -->
  <section class="admin" id="admin" hidden>
    <nav class="tabs" id="admin-tabs">
      <button data-tab="analysis" class="on">Mix analysis</button>
      <button data-tab="compare">Compare</button>
      <button data-tab="album">Album</button>
      <button data-tab="tracks">Tracks</button>
      <button data-tab="refs">References</button>
      <button data-tab="settings">Settings</button>
      <button data-tab="manage" id="tab-manage" hidden>Admin</button>
      <button data-tab="help">Help</button>
    </nav>

    <!-- Analysis -->
    <div data-panel="analysis">
      <div class="card panel">
        <h3>Monitoring <span class="h-right"><small>Changes what you hear, not what the meters measure</small><button class="btn small" type="button" id="jump-report" title="Scroll down to the full-track report">Report ↓</button><button class="help-btn" data-help="monitoring" aria-label="Help">?</button></span></h3>
        <div class="monitor-grid">
          <div>
            <div class="ctl-label">Listen</div>
            <div class="seg" id="listen-mode">
              <button data-v="stereo" class="on">Stereo</button><button data-v="mono">Mono</button><button data-v="side">Side only</button>
            </div>
          </div>
          <div>
            <div class="ctl-label">EQ view</div>
            <div class="seg" id="eq-view">
              <button data-v="sum" class="on">Stereo sum</button><button data-v="ms">Mid / Side</button>
            </div>
          </div>
          <div class="target-ctl">
            <div class="ctl-label">Target curve</div>
            <div class="row" style="gap:12px;align-items:center;flex-wrap:nowrap">
              <label class="switch" style="flex:none"><input type="checkbox" id="show-target" checked> Overlay</label>
              <select class="text-in" id="target-select" style="flex:1 1 0;width:auto;padding:6px 8px;font-size:13px"><option value="altrock">Alt rock</option></select>
            </div>
          </div>
          <div class="mon-break" aria-hidden="true"></div>
          <div>
            <div class="ctl-label">Solo band</div>
            <div class="seg" id="solo-band"><button data-v="" class="on">Off</button></div>
          </div>
          <div>
            <div class="ctl-label">Match band to target <button class="help-btn" data-help="match" aria-label="Help">?</button></div>
            <div class="seg" id="match-band"><button data-v="" class="on">Off</button></div>
          </div>
          <div class="hint match-hint" id="match-hint" hidden></div>
        </div>
        <div class="row" style="margin-top:16px;align-items:center">
          <div class="grow">
            <div class="ctl-label">Reference A/B <button class="help-btn" data-help="ab" aria-label="Help">?</button></div>
            <div class="row" style="align-items:center">
              <select class="text-in" id="ref-select" style="flex:1;min-width:160px"><option value="">No reference loaded</option></select>
              <div class="seg" id="ab-switch"><button data-v="track" class="on">A · Mix</button><button data-v="ref">B · Ref</button></div>
              <label class="switch"><input type="checkbox" id="loud-match" checked> Loudness match</label>
            </div>
            <p class="hint" id="ref-status" data-local="Add references in the References tab. Matching is based on integrated LUFS, so you compare tone, not volume.">Upload references in the References tab. Matching is based on integrated LUFS, so you compare tone, not volume.</p>
          </div>
        </div>
      </div>

      <div class="meters">
        <div class="card panel">
          <h3>Loudness <span class="h-right"><button class="btn small" id="meter-reset">Reset</button><button class="help-btn" data-help="loudness" aria-label="Help">?</button></span></h3>
          <div class="lufs-grid">
            <div class="readout big"><div class="k" data-term="Short-term">Short-term</div><div class="v" id="m-short">–</div></div>
            <div class="readout big"><div class="k" data-term="Integrated">Integrated</div><div class="v" id="m-int">–</div></div>
            <div class="readout"><div class="k" data-term="Momentary">Momentary</div><div class="v" id="m-mom">–</div></div>
            <div class="readout"><div class="k" data-term="Peak (sample)">Peak (sample)</div><div class="v" id="m-peak">–</div></div>
          </div>
          <canvas class="meter" id="lufs-hist" style="height:90px;margin-top:10px"></canvas>
          <p class="hint" id="loud-hint">Alt rock masters usually land at −11 to −7 LUFS integrated. Spotify plays everything at −14.</p>
        </div>
        <div class="card panel">
          <h3>Stereo <span class="h-right"><button class="help-btn" data-help="stereo" aria-label="Help">?</button></span></h3>
          <canvas class="meter scope" id="scope"></canvas>
          <div class="bar-meter" style="margin-top:12px">
            <div class="top"><span data-term="Correlation">Phase correlation</span><b id="corr-num">–</b></div>
            <div class="track-bar"><div class="ok-zone" style="left:50%;right:0"></div><div class="centre"></div><div class="needle" id="corr-needle"></div></div>
            <div class="scale"><span>−1</span><span>0</span><span>+1</span></div>
          </div>
        </div>
        <div class="card panel">
          <h3>Low end <span class="h-right"><small>vs target</small><button class="help-btn" data-help="lowend" aria-label="Help">?</button></span></h3>
          <div class="bar-meter">
            <div class="top"><span>Sub 20–56 Hz</span><b id="sub-num">–</b></div>
            <div class="track-bar"><div class="ok-zone" id="sub-ok"></div><div class="centre"></div><div class="needle" id="sub-needle"></div></div>
            <div class="scale"><span>−12</span><span>0 dB</span><span>+12</span></div>
          </div>
          <div class="bar-meter">
            <div class="top"><span>Bass 56–140 Hz</span><b id="bass-num">–</b></div>
            <div class="track-bar"><div class="ok-zone" id="bass-ok"></div><div class="centre"></div><div class="needle" id="bass-needle"></div></div>
            <div class="scale"><span>−12</span><span>0 dB</span><span>+12</span></div>
          </div>
          <div class="bar-meter">
            <div class="top"><span>Low-mid mud 140–450 Hz</span><b id="mud-num">–</b></div>
            <div class="track-bar"><div class="ok-zone" id="mud-ok"></div><div class="centre"></div><div class="needle" id="mud-needle"></div></div>
            <div class="scale"><span>−12</span><span>0 dB</span><span>+12</span></div>
          </div>
          <div class="bar-meter">
            <div class="top"><span data-term="Low-end side">Low-end width (side &lt; 120 Hz)</span><b id="width-num">–</b></div>
            <div class="track-bar"><div class="ok-zone" id="width-ok" style="left:0;width:40%"></div><div class="needle" id="width-needle" style="left:0"></div></div>
            <div class="scale"><span>−30 dB mono</span><span>0 dB wide</span></div>
          </div>
          <p class="hint">Live values average the last ~4 s, so let a section play for a moment.</p>
        </div>
      </div>

      <div class="card panel" id="report-card" style="margin-top:14px;scroll-margin-top:12px">
        <h3>Full-track report <span class="h-right"><small id="report-for"></small><button class="help-btn" data-help="report" aria-label="Help">?</button></span></h3>
        <div class="report-actions">
          <div class="seg" id="report-src" title="Show the report for your mix or for the loaded reference"><button data-v="mix" class="on">Mix</button><button data-v="ref" disabled>Reference</button></div>
          <button class="btn primary" id="analyse-btn">Analyse current track</button>
          <button class="btn" id="report-cmp" hidden>Compare mix vs reference</button>
          <span class="hint" id="analyse-status" style="margin:0"></span>
        </div>
        <div class="progress" id="analyse-progress" hidden><i></i></div>
        <div id="report"></div>
      </div>
    </div>

    <!-- Local compare -->
    <div data-panel="compare" hidden>
      <div class="card panel">
        <h3>Compare <span class="h-right"><small>Local files stay on this computer, nothing is uploaded</small><button class="help-btn" data-help="compare" aria-label="Help">?</button></span></h3>
        <div class="drop-pair">
          <div class="cmp-slot">
            <label class="drop" id="cmp-drop-a"><input type="file" accept=".wav,.flac,.mp3,audio/wav,audio/x-wav,audio/flac,audio/mpeg" id="cmp-file-a"><b>A</b><span>Drop a WAV, FLAC or MP3, or click</span><em id="cmp-name-a"></em></label>
            <select class="text-in cmp-src" id="cmp-src-a" aria-label="Source for A"><option value="">…or pick an album track / reference</option></select>
          </div>
          <div class="cmp-slot">
            <label class="drop" id="cmp-drop-b"><input type="file" accept=".wav,.flac,.mp3,audio/wav,audio/x-wav,audio/flac,audio/mpeg" id="cmp-file-b"><b>B</b><span>Drop a WAV, FLAC or MP3, or click</span><em id="cmp-name-b"></em></label>
            <select class="text-in cmp-src" id="cmp-src-b" aria-label="Source for B"><option value="">…or pick an album track / reference</option></select>
          </div>
        </div>
        <div class="row" style="margin-top:12px;align-items:center">
          <button class="btn primary" id="cmp-run" disabled>Analyse &amp; compare</button>
          <span class="hint" id="cmp-status" style="margin:0"></span>
        </div>
        <div class="progress" id="cmp-progress" hidden><i></i></div>
      </div>
      <div id="cmp-result"></div>
    </div>

    <!-- Album -->
    <div data-panel="album" hidden>
      <div class="card panel">
        <h3>Album consistency <span class="h-right"><button class="btn small" id="album-run">Analyse missing / outdated</button><button class="help-btn" data-help="album" aria-label="Help">?</button></span></h3>
        <div class="progress" id="album-progress" hidden><i></i></div>
        <div id="album-result"><p class="hint">Loading saved analyses…</p></div>
        <!-- parked here between redraws; album.js shows it in the Album tone heading -->
        <div hidden id="album-target-home"><label class="album-target-pick">Target <select class="text-in" id="album-target" title="Target curve for the tonal balance chart (the same one Mix analysis uses)"></select></label></div>
      </div>
    </div>

    <!-- Tracks -->
    <div data-panel="tracks" hidden>
      <div class="card panel">
        <h3>Add tracks <small>Pick one file or the whole album, or drop them here</small></h3>
        <form id="add-form">
          <div class="row">
            <label class="btn file-pick"><span id="add-file-label">Choose MP3, WAV or FLAC…</span><input type="file" name="file" accept=".mp3,.wav,.flac,audio/mpeg,audio/wav,audio/x-wav,audio/flac" multiple></label>
            <label class="field grow single-only">Song title<input class="text-in" name="title" required maxlength="200" placeholder="Filled from the file name"></label>
            <label class="field bounce-field single-only">Bounce<input class="text-in mono" name="bounce" inputmode="numeric" pattern="\d{0,6}" maxlength="6" placeholder="–"></label>
            <button class="btn primary" type="submit" data-local="Add">Upload</button>
          </div>
          <p class="hint flac-note" data-local="WAV files are converted to FLAC in your browser before they're stored: lossless (identical audio, about half the size), so they use less of your disk. 32-bit float WAVs are stored as 24-bit. Nothing is uploaded.">WAV files are converted to FLAC in your browser before uploading: lossless (identical audio, about half the size), so they upload faster and use less of your space. 32-bit float WAVs are stored as 24-bit.</p>
          <div id="bulk" hidden>
            <ul class="bulk-list" id="bulk-list"></ul>
            <div class="row" style="align-items:center"><button class="btn small" type="button" id="bulk-cancel">Cancel</button><span class="hint" style="margin:0">A file whose title matches an existing track replaces it. If two files are the same song, the higher bounce is used and the other is skipped. # sets the running order.</span></div>
          </div>
        </form>
        <div class="progress" id="add-progress" hidden><i></i></div>
        <div class="hint">
          <p style="margin:0 0 4px"><b>How file names are read</b>, e.g. <span class="mono">1. Artist - Song Title 7.mp3</span>:</p>
          <ul style="margin:0;padding-left:18px;line-height:1.7">
            <li><span class="mono">1.</span> is the position in the running order (optional).</li>
            <li><span class="mono">Artist -</span> is removed if it matches this project's artist (optional).</li>
            <li><span class="mono">Song Title</span> is the track title.</li>
            <li><span class="mono">7</span> at the end is the bounce number (<span class="mono">v7</span>, <span class="mono">(7)</span> and <span class="mono">#7</span> work too).</li>
          </ul>
          <p style="margin:6px 0 0">The player shows it as “1. Artist - Song Title”. Adding a file with the same title replaces that track, and the new file's bounce number is used. Bounce numbers are only shown to you.</p>
        </div>
      </div>
      <div class="card panel">
        <h3>Running order</h3>
        <ul class="manage-list" id="manage-list"></ul>
      </div>
    </div>

    <!-- References -->
    <div data-panel="refs" hidden>
      <div class="card panel">
        <h3>Add reference track <small>Private: never shown to listeners</small></h3>
        <form id="ref-form" class="row">
          <label class="field grow">Name<input class="text-in" name="title" required maxlength="200" placeholder="e.g. Band – Song (2023 master)"></label>
          <label class="btn file-pick"><span id="ref-file-label">Choose MP3, WAV or FLAC…</span><input type="file" name="file" accept=".mp3,.wav,.flac,audio/mpeg,audio/wav,audio/x-wav,audio/flac" required></label>
          <button class="btn primary" type="submit" data-local="Add">Upload</button>
        </form>
        <div class="progress" id="ref-progress" hidden><i></i></div>
        <p class="hint">Lossless (WAV/FLAC) gives the most accurate tone and true-peak readings. WAV is converted to FLAC (lossless) before it's stored. Each reference can be used for A/B, as the target curve, for its own full report, or in Compare.</p>
      </div>
      <div class="card panel">
        <h3>References</h3>
        <ul class="manage-list" id="ref-list"></ul>
      </div>
    </div>

    <!-- Settings -->
    <div data-panel="settings" hidden>
      <div class="card panel">
        <h3>Project</h3>
        <form id="settings-form">
          <div class="row">
            <label class="field grow">Artist<input class="text-in" name="artist" maxlength="100"></label>
            <label class="field grow">Title<input class="text-in" name="album_title" maxlength="150" required></label>
            <label class="field">Type
              <select class="text-in" name="kind"><option value="lp">LP (album)</option><option value="ep">EP</option></select>
            </label>
          </div>
          <label class="field" style="max-width:360px;margin-bottom:18px">Analyser detail
            <select class="text-in" name="eq_detail">
              <option value="3">1/3 octave · 30 points (classic graphic EQ)</option>
              <option value="6">1/6 octave · 60 points</option>
              <option value="12">1/12 octave · 120 points</option>
              <option value="24">1/24 octave · 240 points (most detail)</option>
            </select>
          </label>
          <p class="hint" style="margin-top:-8px">Applies to the live EQ (for listeners too), the report charts, Compare and Album. They all use the same measurement, so they match at every setting. Findings, tolerance and zone numbers are always judged in 1/3 octaves.</p>
          <button class="btn primary" type="submit">Save settings</button>
        </form>
      </div>
      <div class="card panel">
        <h3>Cover <small>Square JPEG, PNG or WebP, at least 1000 × 1000, under 5 MB</small></h3>
        <div class="row" style="align-items:center">
          <img class="cover-thumb" id="cover-thumb" alt="" hidden>
          <label class="btn file-pick"><span data-local="Choose cover…">Upload cover…</span><input type="file" id="cover-file" accept="image/jpeg,image/png,image/webp"></label>
          <button class="btn danger" id="cover-remove" type="button" hidden>Remove</button>
        </div>
        <p class="hint">Also used for Discord/iMessage link previews and phone lock-screen art.</p>
      </div>
      <div class="card panel" id="project-card">
        <h3>This project <small id="project-card-title"></small></h3>
        <div class="row" style="align-items:center;gap:10px" id="featured-row" hidden>
          <span class="hint grow" id="featured-status" style="margin:0"></span>
          <button class="btn" type="button" id="featured-btn">Show on jambi.co.uk</button>
        </div>
        <div id="album-key-box" hidden>
          <div class="row" style="align-items:center;gap:10px;margin-top:8px">
            <span class="hint grow" style="margin:0">jambi.co.uk copies this project when you click <b>Sync</b> in its admin panel. Connect it once with an album key.</span>
            <button class="btn" type="button" id="album-key-btn">Make album key</button>
          </div>
          <input class="text-in mono" id="album-key-out" readonly hidden aria-label="Album key" style="width:100%;margin-top:8px">
        </div>
        <div id="storage-box" hidden>
          <div class="ctl-label" style="margin-top:14px">Where the audio is kept</div>
          <div class="row" style="align-items:center;gap:10px;margin-top:4px">
            <span class="hint grow" id="storage-status" style="margin:0"></span>
            <button class="btn" type="button" id="storage-btn" hidden></button>
          </div>
          <div class="progress" id="storage-progress" hidden><i></i></div>
        </div>
        <details class="guide" id="delete-project-box" style="margin-top:12px">
          <summary>Delete this project</summary>
          <p class="hint">Deletes its tracks, saved analyses and cover for good. Your references stay (they belong to your account). Type the project title to confirm.</p>
          <form class="row" id="delete-project-form" style="align-items:flex-end">
            <label class="field grow">Project title<input class="text-in" name="confirm" autocomplete="off"></label>
            <button class="btn danger" type="submit">Delete project</button>
          </form>
        </details>
      </div>
      <div class="card panel" id="plugin-card">
        <h3>Mix bus plugin <small>Windows VST3 · put it last on your master bus</small></h3>
        <p class="hint" style="margin-top:0">The same live EQ, loudness meters and full report as this page, inside your DAW: play the song through and get the report without exporting. Load a reference into it for level-matched A/B. It works on its own; linking it to your account adds your references and a comparison with your current project.</p>
        <div class="row" style="align-items:center;margin:12px 0 18px">
          <a class="btn primary" id="plugin-dl" hidden>Download installer</a>
          <span class="hint" id="plugin-dl-info" style="margin:0"></span>
        </div>
        <div class="ctl-label">Link to your account</div>
        <p class="hint" id="plugin-link-status" style="margin-top:4px">&nbsp;</p>
        <div class="row" style="align-items:center">
          <button class="btn" id="plugin-link" type="button">Make a link code</button>
          <button class="btn danger" id="plugin-unlink" type="button" hidden>Unlink</button>
        </div>
        <div id="plugin-code" style="margin-top:12px" hidden></div>

        <details class="guide">
          <summary>How to use the plugin</summary>
          <h4>Install</h4>
          <ol>
            <li>Download and run the installer. Windows may warn because it isn't code-signed: click <b>More info → Run anyway</b>.</li>
            <li>It installs the VST3 into <code>Common Files\VST3</code>, where Studio One looks by default, plus a standalone app. Rescan plug-ins in Studio One if it doesn't show up.</li>
            <li>Put <b>MixHog</b> last on your main bus, after the limiter, so it hears exactly what you'd export.</li>
          </ol>
          <h4>Install on Arch Linux (standalone app)</h4>
          <ol>
            <li>Install the build tools once: <code>sudo pacman -S --needed base-devel cmake ninja git</code></li>
            <li>From the repo: <code>cd plugin/packaging/arch &amp;&amp; makepkg -si</code>. It builds the app and installs it through pacman, with a menu entry.</li>
            <li>Run <b>MixHog</b> from your app menu, or <code>mixhog</code> in a terminal.</li>
            <li>To upgrade, pull and run <code>makepkg -si</code> again. To remove: <code>sudo pacman -R mixhog</code>.</li>
          </ol>
          <h4>Meters</h4>
          <p>The same live EQ, loudness and stereo meters as the Mix analysis tab here, at the same Analyser detail setting. They measure whatever you're hearing, so they reset when you switch between <b>A · Mix</b> and <b>B · Ref</b>, just like on this page. Integrated loudness only counts while Studio One is playing; press Reset before playing from the top.</p>
          <h4>Capture: the report without exporting</h4>
          <ol>
            <li>Press <b>Arm capture</b> in the top bar.</li>
            <li>Play the song in Studio One. Recording starts with playback and stops when you stop.</li>
            <li>Press <b>Analyse</b>. You get the full report from this site (findings, tonal balance, mid/side, spectrogram, resonances), worked out from the lossless master bus.</li>
          </ol>
          <p>Capture always records your mix, even while you're listening to the reference. The uploaded MP3 will read very slightly differently here because of the encode.</p>
          <h4>Reference A/B</h4>
          <ul>
            <li>In the <b>Reference</b> tab, load a WAV, FLAC, AIFF or MP3 (or one of your references from this site once linked), then use <b>A · Mix / B · Ref</b> in the top bar.</li>
            <li><b>Follow the song</b> plays the reference at your song position plus an offset (set the offset so its chorus lines up with yours). <b>Free</b> runs it on its own timeline with a seek bar, and loops.</li>
            <li><b>Match to my mix</b> turns the reference down or up to your mix's loudness (from your capture, or measured live), so you compare tone, not volume.</li>
            <li>The reference's whole-song curve shows as a dashed line on the EQ. You can also pick it as the <b>Target</b> above the analyser, and see its own report under Report → Reference.</li>
          </ul>
          <h4>Targets and band solo</h4>
          <ul>
            <li>The <b>Target</b> dropdown above the analyser picks what everything compares against: a genre (rock, metal, pop, folk, hip-hop) or your loaded reference. The low-end dials, the report's findings and its loudness range all follow it.</li>
            <li>Genre curves are estimates of each style's typical balance. A reference track is always more exact.</li>
            <li><b>Solo band</b> under the analyser lets you hear one range on its own. The bands are the same as the low-end dials and the report's findings (Sub 20–56 Hz, Bass 56–140, Low mids 140–450…), here and on this site. It changes only what you hear; the meters still measure everything.</li>
          </ul>
          <h4>Standalone: analyse anything you're listening to</h4>
          <ol>
            <li>Open the <b>MixHog</b> app (installed alongside the VST3; on Arch, the <code>mixhog</code> package).</li>
            <li>In its Settings, under <b>Monitor source</b>, pick the output you listen on (speakers, headphones or interface).</li>
            <li>Play music in any app. The analyser, loudness meters and targets work on it, and <b>Capture</b> (Start now / Stop) gives you the full report for a commercial track.</li>
          </ol>
          <ul>
            <li><b>Arch Linux:</b> the default output is measured <i>before</i> EasyEffects, so your headphone EQ doesn't colour the analysis. <b>Solo band</b> and <b>Mono/Side</b> work: while one is on, the app quietly routes Spotify (or whatever is playing) through itself and back into EasyEffects, so you still hear it through your EQ. Set them back to Off and everything returns to how it was.</li>
            <li><b>Windows:</b> analysis only. You hear the music as normal and the app outputs nothing, so there's no band solo or listen modes (hearing them would need a virtual audio cable).</li>
            <li>Reference A/B needs the audio input. Choose <b>Audio input</b> to go back to your interface's input.</li>
          </ul>
          <h4>Linking to this site (optional)</h4>
          <ol>
            <li>Press <b>Make a link code</b> above and copy it.</li>
            <li>In the plugin, go to Settings, paste it and press <b>Link</b>.</li>
          </ol>
          <p>That adds:</p>
          <ul>
            <li><b>Your references from this site</b>: they download once and are kept on your PC.</li>
            <li><b>Album</b>: this mix shown in place of its track, against the album average.</li>
            <li><b>This mix is…</b> (Report tab): shows the changes since that track's last saved analysis.</li>
          </ul>
          <p>The code is read-only (the plugin can't change anything here). Making a new code cancels the old one, and <b>Unlink</b> cancels it straight away.</p>
        </details>
      </div>
    </div>

    <!-- Help -->
    <!-- Admin (role admin only): server storage, users (Give cloud storage), publish requests -->
    <div data-panel="manage" hidden>
      <div class="card panel" id="server-card">
        <h3>Server storage <small>everyone's tracks and references on the shared hosting</small></h3>
        <div class="server-meter"><i><b id="server-bar"></b></i><span id="server-text" class="mono"></span></div>
        <p class="hint" id="server-hint"></p>
      </div>
      <div class="card panel" id="stats-card">
        <h3>Usage <small>anonymous counts from the app, last 30 days; your own use isn't counted</small></h3>
        <div id="stats-body"><p class="hint">Loading…</p></div>
      </div>
      <div class="card panel" id="users-card">
        <h3>Users <small id="users-count"></small></h3>
        <ul class="manage-list user-list" id="user-list"></ul>
        <p class="hint">Disabled accounts can still log in, but only to delete their tracks or their account; their plugin link stops working. Deleting removes everything they uploaded, for good.</p>
      </div>
    </div>

    <div data-panel="help" hidden>
      <div class="card panel help-page" id="help-page"></div>
    </div>
  </section>
</main>

<footer><span class="legal-links"><a href="https://discord.gg/X7Xr9yFtqZ" target="_blank" rel="noopener">Discord</a><?php if ($tipUrl !== ''): ?><a href="<?= $e($tipUrl) ?>" target="_blank" rel="noopener">Support</a><?php endif; ?><a href="legal.php?p=privacy">Privacy</a><a href="legal.php?p=terms">Terms</a><a href="#" id="report-link" hidden>Report a problem</a></span><button class="link-btn" id="login-open">Log in</button><a class="link-btn" id="footer-app" href="<?= $e($appUrl) ?>/" hidden>Mix tools: log in</a></footer>

<!-- Admin: compact player docked at the bottom once the main player scrolls out of view -->
<div class="dock" id="dock" aria-label="Player" hidden>
  <div class="dock-in">
    <div class="transport">
      <button class="icon-btn" id="dock-prev" aria-label="Previous"><svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zM9.5 12 18 6v12z"/></svg></button>
      <button class="icon-btn play-btn" id="dock-play" aria-label="Play"><svg viewBox="0 0 24 24"><path id="dock-play-icon" d="M8 5v14l11-7z"/></svg></button>
      <button class="icon-btn" id="dock-next" aria-label="Next"><svg viewBox="0 0 24 24"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg></button>
    </div>
    <div class="dock-now"><div class="dock-title" id="dock-title"></div><div class="dock-time mono"><span id="dock-cur">0:00</span> / <span id="dock-dur">0:00</span></div></div>
    <input type="range" id="dock-seek" min="0" max="1000" value="0" step="1" aria-label="Seek">
    <div class="volume dock-vol">
      <svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4z"/></svg>
      <input type="range" id="dock-volume" min="0" max="100" value="85" aria-label="Volume">
    </div>
    <button class="icon-btn" id="dock-top" aria-label="Back to the player" title="Back to the player"><svg viewBox="0 0 24 24"><path d="M12 7.4 5.4 14l1.4 1.4 5.2-5.2 5.2 5.2 1.4-1.4z"/></svg></button>
  </div>
</div>

<aside class="drawer" id="help-drawer" aria-hidden="true">
  <div class="drawer-head"><h2 id="help-title">Help</h2><button class="icon-btn" id="help-close" aria-label="Close help"><svg viewBox="0 0 24 24"><path d="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z"/></svg></button></div>
  <div class="drawer-body" id="help-body"></div>
</aside>

<dialog id="login-dialog">
  <!-- one dialog, three modes: login / signup / forgot (accounts.js) -->
  <form id="login-form" method="dialog" novalidate>
    <h2 id="login-title">Log in</h2>
    <p class="hint" id="login-intro" hidden></p>
    <label class="field" data-in="signup">Username <small class="hint" style="margin:0">optional: shown instead of your email, and you can log in with it</small><input class="text-in" name="name" autocomplete="username" maxlength="30" placeholder="e.g. your artist or band name"></label>
    <label class="field" data-in="login signup forgot"><span id="login-id-label">Email</span><input class="text-in" type="email" name="email" autocomplete="email" maxlength="254"></label>
    <label class="field" data-in="login signup">Password<input class="text-in" type="password" name="password" autocomplete="current-password" maxlength="72"></label>
    <label class="field" data-in="signup">Confirm password<input class="text-in" type="password" name="confirm" autocomplete="new-password" maxlength="72"></label>
    <label class="switch agree" data-in="signup"><input type="checkbox" name="agree"> <span>I agree to the <a href="legal.php?p=terms" target="_blank" rel="noopener">Terms of use</a> and <a href="legal.php?p=privacy" target="_blank" rel="noopener">Privacy policy</a></span></label>
    <div class="turnstile" id="login-turnstile" hidden></div>
    <div class="err" id="login-err"></div>
    <p class="hint" id="login-done" hidden></p>
    <div class="row">
      <button class="btn" type="button" id="login-cancel">Cancel</button>
      <button class="btn primary" type="submit" id="login-submit">Log in</button>
    </div>
    <p class="login-links">
      <button class="link-btn" type="button" data-mode="forgot" data-in="login">Forgot password?</button>
      <button class="link-btn" type="button" data-mode="signup" data-in="login">No account? Sign up free</button>
      <button class="link-btn" type="button" data-mode="login" data-in="signup forgot">Back to log in</button>
      <button class="link-btn" type="button" id="login-resend" hidden>Send the confirmation email again</button>
    </p>
  </form>
</dialog>

<dialog id="project-dialog">
  <form id="project-form" method="dialog" novalidate>
    <h2 id="project-dialog-title">New project</h2>
    <p class="hint" id="project-dialog-intro" hidden>Start with a project: an album or EP you're mixing. You can make more later.</p>
    <label class="field">Title<input class="text-in" name="title" maxlength="150" placeholder="e.g. Bedrock"></label>
    <label class="field">Artist<input class="text-in" name="artist" maxlength="100"></label>
    <label class="field">Type
      <select class="text-in" name="kind"><option value="lp">LP (album)</option><option value="ep">EP</option></select>
    </label>
    <label class="field" id="project-storage" hidden>Keep the audio
      <select class="text-in" name="storage"><option value="cloud">In the cloud: on any device</option><option value="device">On this computer: stays in this browser</option></select>
    </label>
    <div class="err" id="project-err"></div>
    <div class="row">
      <button class="btn" type="button" id="project-cancel">Cancel</button>
      <button class="btn primary" type="submit">Create project</button>
    </div>
  </form>
</dialog>

<dialog id="account-dialog">
  <form id="account-form" method="dialog" novalidate>
    <h2>Account</h2>
    <p class="hint">Email: <span id="account-email">hidden</span> <button class="link-btn" type="button" id="account-email-show">Show</button></p>
    <div class="ctl-label">Username</div>
    <div class="row" style="justify-content:flex-start;margin-top:0">
      <input class="text-in" name="display_name" maxlength="30" autocomplete="username" placeholder="Shown instead of your email; log in with it too" aria-label="Username" style="flex:1">
      <button class="btn" type="button" id="account-name-save">Save</button>
    </div>
    <div class="ctl-label">Change password</div>
    <label class="field">Current password<input class="text-in" type="password" name="current" autocomplete="current-password" maxlength="72"></label>
    <label class="field">New password <small class="hint" style="margin:0">at least 10 characters</small><input class="text-in" type="password" name="password" autocomplete="new-password" maxlength="72"></label>
    <label class="field">Confirm new password<input class="text-in" type="password" name="confirm_new" autocomplete="new-password" maxlength="72"></label>
    <p class="hint">Changing it logs you out everywhere else.</p>
    <div class="err" id="account-err"></div>
    <div class="row">
      <button class="btn" type="button" id="account-close">Close</button>
      <button class="btn primary" type="submit">Change password</button>
    </div>
    <div class="ctl-label" style="margin-top:18px">Your data</div>
    <p class="hint"><a href="api/account.php?action=export">Download my data</a> (everything stored about your account, as a file). Your audio downloads from your projects.</p>
    <details class="guide" id="delete-account" style="margin-top:8px">
      <summary>Delete my account</summary>
      <p class="hint">Deletes your account, projects, tracks, references and analyses for good. Download anything you want to keep first.</p>
      <label class="field">Password<input class="text-in" type="password" name="del_password" autocomplete="current-password" maxlength="72"></label>
      <label class="field">Type DELETE<input class="text-in mono" name="del_confirm" autocomplete="off" maxlength="10"></label>
      <button class="btn danger" type="button" id="delete-account-btn">Delete my account</button>
    </details>
  </form>
</dialog>

<div class="toast" id="toast"></div>

<audio id="audio-track" preload="metadata"></audio>
<audio id="audio-track-2" preload="none"></audio>
<audio id="audio-ref" preload="auto"></audio>

<script src="assets/js/bands.js?v=39"></script>
<script src="assets/js/report.js?v=38"></script>
<script src="assets/js/live.js?v=43"></script>
<script src="assets/js/local-store.js?v=40"></script>
<script src="assets/js/app.js?v=48"></script>
<script src="assets/js/help.js?v=41"></script>
<script src="assets/js/compare.js?v=38"></script>
<script src="assets/js/album.js?v=39"></script>
<script src="assets/js/plugin-link.js?v=37"></script>
<script src="assets/js/accounts.js?v=42"></script>
<script src="assets/js/projects.js?v=41"></script>
<script src="assets/js/site.js?v=42"></script>
<script src="assets/js/users.js?v=40"></script>
<script src="assets/js/stats.js?v=37"></script>
</body>
</html>
