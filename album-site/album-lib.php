<?php
/*
 * The album site (jambi.co.uk): shared helpers.
 *
 * A stripped-down listener page for one album, copied from MixHog's featured project by the Sync
 * button in admin.php. No database: everything is JSON files plus the synced audio in a data folder
 * that lives outside the web root when it can (../jambi-album), else album-data/ with a deny-all
 * .htaccess. album-config.php (optional, not in git) can set 'data_dir'.
 *
 *   data/admin.json     password hash + session epoch
 *   data/link.json      the MixHog site and album key (read-only key, reaches the featured project only)
 *   data/album.json     the synced album: title, artist, cover, tracks (with their local file names)
 *   data/settings.json  what listeners see: note, bounce numbers, downloads, gapless, per-track hide/download
 *   data/files/         the audio and the cover
 */
if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    http_response_code(404);
    exit;
}

const ALBUM_KEY_PREFIX = 'MIXHOGALBUM1.';
const PASSWORD_MIN = 10;
const AUDIO_TYPES = ['mp3' => 'audio/mpeg', 'flac' => 'audio/flac', 'wav' => 'audio/wav'];
const IMAGE_TYPES = ['jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp'];

function album_cfg(): array
{
    static $c = null;
    if ($c === null) {
        $f = __DIR__ . '/album-config.php';
        $c = is_file($f) ? (array)require $f : [];
    }
    return $c;
}

function data_dir(): string
{
    static $d = null;
    if ($d !== null) {
        return $d;
    }
    $candidates = array_filter([album_cfg()['data_dir'] ?? null, dirname(__DIR__) . '/jambi-album', __DIR__ . '/album-data']);
    foreach ($candidates as $c) {
        if ((is_dir($c) || @mkdir($c, 0750, true)) && is_writable($c)) {
            $d = $c;
            break;
        }
    }
    if ($d === null) {
        http_response_code(500);
        exit('The album site can\'t create its data folder.');
    }
    // inside the web root: make sure nobody can read it directly
    $root = realpath(__DIR__);
    if (strpos((string)realpath($d), (string)$root) === 0 && !is_file($d . '/.htaccess')) {
        file_put_contents($d . '/.htaccess', "Require all denied\n<IfModule !mod_authz_core.c>\n  Deny from all\n</IfModule>\n");
    }
    if (!is_dir($d . '/files')) {
        @mkdir($d . '/files', 0750);
    }
    return $d;
}

// ------------------------------------------------------------------ JSON files

function jread(string $name, ?array $default = []): ?array
{
    $f = data_dir() . '/' . $name . '.json';
    if (!is_file($f)) {
        return $default;
    }
    $v = json_decode((string)file_get_contents($f), true);
    return is_array($v) ? $v : $default;
}

function jwrite(string $name, array $value): void
{
    $f = data_dir() . '/' . $name . '.json';
    $tmp = $f . '.tmp' . bin2hex(random_bytes(4));
    file_put_contents($tmp, json_encode($value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT), LOCK_EX);
    rename($tmp, $f);
}

function jdelete(string $name): void
{
    $f = data_dir() . '/' . $name . '.json';
    if (is_file($f)) {
        unlink($f);
    }
}

function json_out(array $data, int $code = 200): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function fail(string $message, int $code = 400): void
{
    json_out(['error' => $message], $code);
}

// ------------------------------------------------------------------ the album and its settings

function album(): ?array
{
    return jread('album', null);
}

function settings(): array
{
    $s = jread('settings', []) + ['note' => '', 'show_bounce' => false, 'downloads' => false, 'gapless' => true, 'tracks' => []];
    if (!is_array($s['tracks'])) {
        $s['tracks'] = [];
    }
    return $s;
}

function file_path(string $name): string
{
    return data_dir() . '/files/' . basename($name);
}

/** One track's listener settings: hidden, and download 'default' (the album switch) / 'on' / 'off'. */
function track_settings(array $s, int $id): array
{
    $t = $s['tracks'][(string)$id] ?? [];
    return ['hidden' => !empty($t['hidden']), 'download' => in_array($t['download'] ?? '', ['on', 'off'], true) ? $t['download'] : 'default'];
}

/** What listeners get: hidden tracks left out, bounce numbers and downloads only when switched on. */
function public_album(): ?array
{
    $a = album();
    if (!$a) {
        return null;
    }
    $s = settings();
    $tracks = [];
    foreach ($a['tracks'] as $t) {
        $ts = track_settings($s, (int)$t['id']);
        if ($ts['hidden'] || empty($t['file']) || !is_file(file_path($t['file']))) {
            continue;
        }
        $dl = $ts['download'] === 'on' || ($ts['download'] === 'default' && $s['downloads']);
        $q = 'id=' . (int)$t['id'] . '&v=' . (int)$t['version'];
        $tracks[] = [
            'id'       => (int)$t['id'],
            'n'        => count($tracks) + 1,
            'title'    => (string)$t['title'],
            'duration' => $t['duration'],
            'waveform' => $t['waveform'] ?? null,
            'url'      => 'play.php?' . $q,
            'download' => $dl ? 'play.php?' . $q . '&dl=1' : null,
            'bounce'   => $s['show_bounce'] && $t['bounce'] !== null ? (int)$t['bounce'] : null,
        ];
    }
    return [
        'title'   => (string)$a['title'],
        'artist'  => (string)$a['artist'],
        'kind'    => (string)($a['kind'] ?? 'lp'),
        'cover'   => !empty($a['cover']['file']) && is_file(file_path($a['cover']['file'])) ? 'play.php?cover=1&v=' . rawurlencode($a['cover']['file']) : null,
        'note'    => (string)$s['note'],
        'gapless' => (bool)$s['gapless'],
        'tracks'  => $tracks,
    ];
}

// ------------------------------------------------------------------ admin login

function is_https(): bool
{
    return (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
}

function start_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    session_name('jambi_album');
    session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'secure' => is_https(), 'httponly' => true, 'samesite' => 'Strict']);
    session_start();
}

function admin_info(): array
{
    return jread('admin', []) + ['hash' => '', 'epoch' => 1];
}

function is_admin(): bool
{
    start_session();
    $a = admin_info();
    return $a['hash'] !== '' && !empty($_SESSION['album_admin']) && (int)($_SESSION['album_epoch'] ?? 0) === (int)$a['epoch'];
}

function csrf_token(): string
{
    start_session();
    if (empty($_SESSION['album_csrf'])) {
        $_SESSION['album_csrf'] = bin2hex(random_bytes(16));
    }
    return $_SESSION['album_csrf'];
}

function require_admin(): void
{
    if (!is_admin()) {
        fail('Log in first', 401);
    }
    $sent = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    if (!is_string($sent) || !hash_equals(csrf_token(), $sent)) {
        fail('Reload the page and try again', 403);
    }
}

function client_ip(): string
{
    $cf = $_SERVER['HTTP_CF_CONNECTING_IP'] ?? '';
    return filter_var($cf, FILTER_VALIDATE_IP) ? $cf : (string)($_SERVER['REMOTE_ADDR'] ?? '');
}

/** Failed logins per IP: at most $max in $minutes. */
function check_attempts(int $max = 5, int $minutes = 15): void
{
    $now = time();
    $all = array_filter(jread('attempts', []), fn($list) => is_array($list));
    $mine = array_filter($all[client_ip()] ?? [], fn($t) => $t > $now - $minutes * 60);
    if (count($mine) >= $max) {
        fail('Too many attempts. Try again in ' . $minutes . ' minutes.', 429);
    }
}

function note_attempt(): void
{
    $now = time();
    $all = array_filter(jread('attempts', []), fn($list) => is_array($list));
    $all[client_ip()][] = $now;
    foreach ($all as $ip => $list) {   // forget anything older than a day
        $all[$ip] = array_values(array_filter($list, fn($t) => $t > $now - 86400));
        if (!$all[$ip]) {
            unset($all[$ip]);
        }
    }
    jwrite('attempts', $all);
}

/** First run: a one-time setup code in the data folder proves you own the hosting account. */
function setup_code(): string
{
    $f = data_dir() . '/SETUP-CODE.txt';
    if (!is_file($f)) {
        file_put_contents($f, strtoupper(bin2hex(random_bytes(4))) . "\n");
    }
    return trim((string)file_get_contents($f));
}

// ------------------------------------------------------------------ talking to MixHog

/** MIXHOGALBUM1.<base64url site>.<48 hex>  ->  ['site' => ..., 'token' => ...] or null */
function parse_album_key(string $key): ?array
{
    $key = preg_replace('/\s+/', '', $key) ?? '';   // pasted keys sometimes pick up spaces or line breaks
    if (strpos($key, ALBUM_KEY_PREFIX) !== 0) {
        return null;
    }
    $parts = explode('.', substr($key, strlen(ALBUM_KEY_PREFIX)));
    if (count($parts) !== 2 || !preg_match('/^[a-f0-9]{48}$/', $parts[1])) {
        return null;
    }
    $site = base64_decode(strtr($parts[0], '-_', '+/'), true);
    if (!is_string($site) || !preg_match('#^https?://[a-z0-9.:\[\]-]+(/[^\s]*)?$#i', $site)) {
        return null;
    }
    return ['site' => rtrim($site, '/'), 'token' => $parts[1]];
}

/**
 * GET api/album_sync.php on MixHog. With $toFile the body is written there (big audio files).
 * Returns [HTTP status, body or '' when written to a file, error text].
 */
function mixhog_get(array $link, string $query = '', ?string $toFile = null): array
{
    $url = $link['site'] . '/api/album_sync.php' . ($query !== '' ? '?' . $query : '');
    $headers = ['X-MixHog-Album-Key: ' . $link['token'], 'User-Agent: JambiAlbumSync/1'];
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        $fh = null;
        curl_setopt_array($ch, [
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_CONNECTTIMEOUT => 15,
            CURLOPT_TIMEOUT => 900,
            CURLOPT_FOLLOWLOCATION => false,
        ]);
        if ($toFile !== null) {
            $fh = fopen($toFile, 'wb');
            curl_setopt($ch, CURLOPT_FILE, $fh);
        } else {
            curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        }
        $body = curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $err = curl_error($ch);
        if ($fh) {
            fclose($fh);
        }
        return [$status, $toFile === null && is_string($body) ? $body : '', $err];
    }
    // no curl: PHP's own HTTP client
    $ctx = stream_context_create(['http' => ['header' => implode("\r\n", $headers), 'timeout' => 900, 'ignore_errors' => true, 'follow_location' => 0]]);
    $in = @fopen($url, 'rb', false, $ctx);
    if (!$in) {
        return [0, '', 'Could not reach ' . $link['site']];
    }
    $meta = stream_get_meta_data($in);
    $status = preg_match('#^HTTP/\S+ (\d{3})#', $meta['wrapper_data'][0] ?? '', $m) ? (int)$m[1] : 0;
    if ($toFile !== null) {
        $out = fopen($toFile, 'wb');
        stream_copy_to_stream($in, $out);
        fclose($out);
        $body = '';
    } else {
        $body = (string)stream_get_contents($in);
    }
    fclose($in);
    return [$status, $body, ''];
}

/** The manifest of MixHog's featured project, or fail() with MixHog's own error message. */
function fetch_manifest(array $link): array
{
    [$status, $body, $err] = mixhog_get($link);
    $data = json_decode($body, true);
    if ($status !== 200 || !is_array($data) || empty($data['ok'])) {
        $msg = is_array($data) && isset($data['error']) ? (string)$data['error'] : ($err !== '' ? $err : 'MixHog answered ' . $status);
        fail('MixHog: ' . $msg, 502);
    }
    return $data;
}

// ------------------------------------------------------------------ files

/** Sends a file with HTTP Range support (seeking; iOS Safari needs 206 responses). */
function stream_file(string $path, string $mime, string $cacheControl, ?string $downloadName = null): void
{
    $size = filesize($path);
    $start = 0;
    $end = $size - 1;
    header('Accept-Ranges: bytes');
    header('Content-Type: ' . $mime);
    header('Cache-Control: ' . $cacheControl);
    header('X-Content-Type-Options: nosniff');
    if ($downloadName !== null) {
        $ascii = preg_replace('/[^A-Za-z0-9 ._()&,\'-]/', '_', $downloadName);
        header('Content-Disposition: attachment; filename="' . $ascii . '"; filename*=UTF-8\'\'' . rawurlencode($downloadName));
    }
    $range = $_SERVER['HTTP_RANGE'] ?? '';
    if ($range !== '' && preg_match('/^bytes=(\d*)-(\d*)$/', trim($range), $m)) {
        if ($m[1] === '' && $m[2] !== '') {
            $start = max(0, $size - (int)$m[2]);
        } else {
            $start = (int)$m[1];
            if ($m[2] !== '') {
                $end = min($end, (int)$m[2]);
            }
        }
        if ($start > $end || $start >= $size) {
            header('Content-Range: bytes */' . $size);
            http_response_code(416);
            exit;
        }
        http_response_code(206);
        header("Content-Range: bytes $start-$end/$size");
    }
    header('Content-Length: ' . ($end - $start + 1));
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'HEAD') {
        exit;
    }
    while (ob_get_level()) {
        ob_end_clean();
    }
    $fh = fopen($path, 'rb');
    fseek($fh, $start);
    $left = $end - $start + 1;
    while ($left > 0 && !feof($fh) && !connection_aborted()) {
        $chunk = fread($fh, (int)min(262144, $left));
        if ($chunk === false || $chunk === '') {
            break;
        }
        echo $chunk;
        $left -= strlen($chunk);
        flush();
    }
    fclose($fh);
    exit;
}

function e($s): string
{
    return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
}

function fmt_time(?float $sec): string
{
    if ($sec === null) {
        return '';
    }
    $s = (int)round($sec);
    return intdiv($s, 60) . ':' . str_pad((string)($s % 60), 2, '0', STR_PAD_LEFT);
}
