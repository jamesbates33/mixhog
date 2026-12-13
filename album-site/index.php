<?php
// jambi.co.uk: the album player. The album is copied from MixHog by the Sync button in admin.php;
// what listeners see (note, bounce numbers, downloads, gapless, hidden tracks) is set there too.
require __DIR__ . '/album-lib.php';
$v = 3; // bump when album-assets change (Cloudflare caches them)
$a = public_album();
$host = preg_replace('/[^a-z0-9.:-]/i', '', (string)($_SERVER['HTTP_HOST'] ?? 'jambi.co.uk'));
$base = (is_https() ? 'https' : 'http') . '://' . $host . '/';
$title = $a ? (($a['artist'] !== '' ? $a['artist'] . ' - ' : '') . $a['title']) : 'Jambi';
$total = $a ? array_sum(array_map(fn($t) => (float)($t['duration'] ?? 0), $a['tracks'])) : 0;
$meta = $a ? count($a['tracks']) . ' track' . (count($a['tracks']) === 1 ? '' : 's') . ($total > 0 ? ' · ' . fmt_time($total) : '') : '';
?><!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title><?= e($title) ?></title>
  <meta name="description" content="<?= e($a ? 'Listen to ' . $title . '.' : 'Jambi') ?>">
  <meta property="og:type" content="music.album">
  <meta property="og:title" content="<?= e($title) ?>">
  <meta property="og:description" content="<?= e($a ? ($a['note'] !== '' ? $a['note'] : 'Listen to ' . $title . '.') : '') ?>">
  <meta property="og:url" content="<?= e($base) ?>">
<?php if ($a && $a['cover']): ?>
  <meta property="og:image" content="<?= e($base . $a['cover']) ?>">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="<?= e($a['cover']) ?>">
<?php endif; ?>
  <meta name="theme-color" content="#0b1214">
  <link rel="stylesheet" href="album-assets/album.css?v=<?= $v ?>">
</head>
<body>
<main class="wrap">
<?php if (!$a || !$a['tracks']): ?>
  <section class="empty">
    <h1><?= e($a ? $title : 'Jambi') ?></h1>
    <p>New music is on its way.</p>
  </section>
<?php else: ?>
  <header class="album">
    <?php if ($a['cover']): ?><img class="cover" src="<?= e($a['cover']) ?>" alt="<?= e($a['title']) ?> cover" width="300" height="300"><?php endif; ?>
    <div class="album-text">
      <div class="kind"><?= $a['kind'] === 'ep' ? 'EP' : 'Album' ?></div>
      <h1><?= e($a['title']) ?></h1>
      <?php if ($a['artist'] !== ''): ?><div class="artist"><?= e($a['artist']) ?></div><?php endif; ?>
      <div class="meta"><?= e($meta) ?></div>
      <?php if ($a['note'] !== ''): ?><p class="note"><?= e($a['note']) ?></p><?php endif; ?>
      <button class="play-all" id="play-all" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg> Play</button>
    </div>
  </header>

  <section class="player" id="player" aria-label="Player">
    <div class="now">
      <button class="ctl" id="prev" type="button" aria-label="Previous track"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2.5v14H6zM20 5v14L9 12z"/></svg></button>
      <button class="ctl big" id="toggle" type="button" aria-label="Play"><svg class="i-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg><svg class="i-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg></button>
      <button class="ctl" id="next" type="button" aria-label="Next track"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5H18v14h-2.5zM4 5v14l11-7z"/></svg></button>
      <div class="now-text"><div class="now-title" id="now-title">&nbsp;</div><div class="now-time mono" id="now-time">0:00 / 0:00</div><div class="now-hint" id="now-hint" hidden></div></div>
    </div>
    <canvas class="wave" id="wave" height="56" aria-label="Seek"></canvas>
    <canvas class="eq" id="eq" height="70" aria-hidden="true"></canvas>
  </section>

  <ol class="tracks" id="tracks">
<?php foreach ($a['tracks'] as $t): ?>
    <li data-id="<?= (int)$t['id'] ?>">
      <button class="t-play" type="button"><span class="t-n mono"><?= (int)$t['n'] ?></span><span class="t-title"><?= e($t['title']) ?></span><?php if ($t['bounce'] !== null): ?><span class="t-bounce mono">bounce <?= (int)$t['bounce'] ?></span><?php endif; ?></button>
      <span class="t-dur mono"><?= e(fmt_time($t['duration'] !== null ? (float)$t['duration'] : null)) ?></span>
      <?php if ($t['download']): ?><a class="t-dl" href="<?= e($t['download']) ?>" download aria-label="Download <?= e($t['title']) ?>" title="Download"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4h2v9.2l3.6-3.6 1.4 1.4-6 6-6-6 1.4-1.4 3.6 3.6zM5 18h14v2H5z"/></svg></a><?php else: ?><span class="t-dl"></span><?php endif; ?>
    </li>
<?php endforeach; ?>
  </ol>
<?php endif; ?>
  <footer class="foot">
    <span>© <?= date('Y') ?> <?= e($a && $a['artist'] !== '' ? $a['artist'] : 'Jambi') ?></span>
    <a href="https://mixhog.app" rel="noopener">Mixed with MixHog</a>
  </footer>
</main>
<?php if ($a && $a['tracks']): ?>
<script id="album-data" type="application/json"><?= json_encode($a, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) ?></script>
<script src="album-assets/player.js?v=<?= $v ?>"></script>
<?php endif; ?>
</body>
</html>
