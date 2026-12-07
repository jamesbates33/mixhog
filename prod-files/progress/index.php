<?php
// Personal progress tracker: songs, with a Creative board (parts to record) and a Mix board
// (notes). Admin only; the data comes from api/progress.php. Rendered by progress.js.
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-cache');
header('X-Robots-Tag: noindex, nofollow');
$v = 9;
// the Turnstile site key for the sign-in form (config turnstile_site_key; empty = no bot check)
$cfg = [];
foreach ([dirname(__DIR__, 2) . '/mixhog-private', dirname(__DIR__, 2) . '/jambi-private', dirname(__DIR__) . '/private'] as $dir) {
    if (is_file($dir . '/config.php')) {
        $cfg = require $dir . '/config.php';
        break;
    }
}
$turnstile = htmlspecialchars((string)($cfg['turnstile_site_key'] ?? ''), ENT_QUOTES, 'UTF-8');
?><!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="theme-color" content="#0a0e0f">
  <title>Progress</title>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%230a0e0f'/%3E%3Cg fill='%232dd4bf'%3E%3Crect x='5' y='6' width='22' height='5' rx='1.5'/%3E%3Crect x='5' y='14' width='15' height='5' rx='1.5'/%3E%3Crect x='5' y='22' width='9' height='5' rx='1.5'/%3E%3C/g%3E%3C/svg%3E">
  <link rel="stylesheet" href="../assets/css/fonts.css?v=31">
  <link rel="stylesheet" href="progress.css?v=<?= $v ?>">
</head>
<body data-turnstile="<?= $turnstile ?>">
  <div id="app" class="wrap"><p class="muted loading">Loading…</p></div>
  <div id="toast" class="toast" hidden></div>
  <script src="progress.js?v=<?= $v ?>"></script>
</body>
</html>
