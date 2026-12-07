<?php
declare(strict_types=1);

// ---------------------------------------------------------------------------
// Shared setup for every API endpoint: config, database, session, helpers.
// ---------------------------------------------------------------------------

if (basename($_SERVER['SCRIPT_FILENAME'] ?? '') === '_bootstrap.php') {
    http_response_code(404);
    exit;
}

define('WEB_ROOT', dirname(__DIR__));
define('TRACKS_DIR', WEB_ROOT . '/uploads/tracks');
define('TRACKS_URL', 'uploads/tracks');
define('COVER_DIR', WEB_ROOT . '/uploads/cover');
define('COVER_URL', 'uploads/cover');

// Private folder: prefer one ABOVE the web root, fall back to the one inside it.
(function () {
    $candidates = [dirname(WEB_ROOT) . '/mixhog-private', dirname(WEB_ROOT) . '/jambi-private', WEB_ROOT . '/private'];
    foreach ($candidates as $dir) {
        if (is_file($dir . '/config.php')) {
            define('PRIVATE_DIR', $dir);
            return;
        }
    }
    http_response_code(500);
    header('Content-Type: application/json');
    echo json_encode(['error' => 'Server not configured: create private/config.php from config.sample.php']);
    exit;
})();

define('REFS_DIR', PRIVATE_DIR . '/refs');          // legacy: references before phase 3
define('FILES_DIR', PRIVATE_DIR . '/files');        // phase 3: every account's audio, in u<id>/
define('UPLOAD_TMP_DIR', PRIVATE_DIR . '/tmp');     // chunked uploads in progress
define('PASSCODE_FILE', PRIVATE_DIR . '/passcode.hash');

$CONFIG = require PRIVATE_DIR . '/config.php';

function config(string $key, $default = null)
{
    global $CONFIG;
    return $CONFIG[$key] ?? $default;
}

// ---------------------------------------------------------------- responses

function json_out($data, int $status = 200): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

function fail(string $message, int $status = 400): void
{
    json_out(['error' => $message], $status);
}

set_exception_handler(function (Throwable $e) {
    error_log('[mixhog] ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    if (!headers_sent()) {
        json_out(['error' => 'Server error'], 500);
    }
});

function require_method(string $method): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== $method) {
        fail('Method not allowed', 405);
    }
}

// ----------------------------------------------------------------- database

function db(): PDO
{
    static $pdo = null;
    if ($pdo === null) {
        $c = config('db');
        $dsn = sprintf('mysql:host=%s;dbname=%s;charset=%s', $c['host'], $c['name'], $c['charset'] ?? 'utf8mb4');
        $pdo = new PDO($dsn, $c['user'], $c['pass'], [
            PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES   => false,
        ]);
    }
    return $pdo;
}

function get_setting(string $name, string $default = ''): string
{
    $stmt = db()->prepare('SELECT value FROM settings WHERE name = ?');
    $stmt->execute([$name]);
    $v = $stmt->fetchColumn();
    return $v === false ? $default : (string)$v;
}

function set_setting(string $name, string $value): void
{
    $stmt = db()->prepare('INSERT INTO settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)');
    $stmt->execute([$name, $value]);
}

// ------------------------------------------------------------------ session

const SESSION_COOKIE = 'mixhog_session';

function start_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        return;
    }
    $secure = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
        || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
    session_name(SESSION_COOKIE);
    session_set_cookie_params([
        'lifetime' => 0,
        'path'     => '/',
        'secure'   => $secure,
        'httponly' => true,
        // Lax, not Strict: links from emails (confirm, reset) must arrive logged in. Writes are
        // still protected by the CSRF header.
        'samesite' => 'Lax',
    ]);
    session_start();
}

/** Ends the session and clears its cookie. */
function end_session(): void
{
    start_session();
    $_SESSION = [];
    $p = session_get_cookie_params();
    setcookie(session_name(), '', [
        'expires' => time() - 42000, 'path' => $p['path'], 'secure' => $p['secure'],
        'httponly' => $p['httponly'], 'samesite' => $p['samesite'] ?? 'Lax',
    ]);
    session_destroy();
}

/** Logs a user in on this browser (new session id, so a planted one can't be reused). */
function login_session(array $user): void
{
    start_session();
    session_regenerate_id(true);
    $_SESSION = [
        'uid'        => (int)$user['id'],
        'epoch'      => (int)$user['session_epoch'],
        'login_time' => time(),
    ];
    db()->prepare('UPDATE users SET last_login_at = NOW() WHERE id = ?')->execute([(int)$user['id']]);
}

/**
 * The logged-in user (row from `users`), or null. A session dies when it is older than
 * session_hours, when the password changed since (session_epoch) or when the account is gone.
 */
function current_user(): ?array
{
    static $user = false;
    if ($user !== false) {
        return $user;
    }
    start_session();
    $uid = (int)($_SESSION['uid'] ?? 0);
    if ($uid <= 0) {
        return $user = null;
    }
    $maxAge = (int)config('session_hours', 12) * 3600;
    $stmt = db()->prepare('SELECT * FROM users WHERE id = ?');
    $stmt->execute([$uid]);
    $row = $stmt->fetch();
    if (!$row || (int)$row['session_epoch'] !== (int)($_SESSION['epoch'] ?? -1)
        || (time() - (int)($_SESSION['login_time'] ?? 0)) > $maxAge) {
        $_SESSION = [];
        session_regenerate_id(true);
        return $user = null;
    }
    return $user = $row;
}

function is_admin(): bool
{
    $u = current_user();
    return $u !== null && $u['role'] === 'admin';
}

/** Admin check that never starts a session for public listeners (no cookie = not admin). */
function viewer_is_admin(): bool
{
    static $admin = null;
    if ($admin === null) {
        $admin = plugin_token_ok() || (!empty($_COOKIE[SESSION_COOKIE]) && is_admin());
    }
    return $admin;
}

function csrf_token(): string
{
    start_session();
    if (empty($_SESSION['csrf'])) {
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['csrf'];
}

function check_csrf(): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
        $sent = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
        if (!is_string($sent) || !hash_equals(csrf_token(), $sent)) {
            fail('Invalid session token, reload the page', 403);
        }
    }
}

/**
 * Plugin link: the MixHog plugin sends a token (X-MixHog-Token; X-Jambi-Token before 1.1) made in Settings. Each
 * account has its own (users.plugin_token_hash, only the SHA-256 is stored). It is read-only:
 * the plugin can fetch that account's tracks, saved analyses and references, never change
 * anything. Disabled accounts' links stop working. Returns the account, or null.
 */
function plugin_user(): ?array
{
    static $u = false;
    if ($u !== false) {
        return $u;
    }
    $sent = $_SERVER['HTTP_X_MIXHOG_TOKEN'] ?? $_SERVER['HTTP_X_JAMBI_TOKEN'] ?? '';
    if (!is_string($sent) || strlen($sent) < 32 || strlen($sent) > 128) {
        return $u = null;
    }
    $stmt = db()->prepare('SELECT * FROM users WHERE plugin_token_hash = ? AND disabled = 0');
    $stmt->execute([hash('sha256', $sent)]);
    $row = $stmt->fetch();
    return $u = ($row ?: null);
}

function plugin_token_ok(): bool
{
    return plugin_user() !== null;
}

/** Any logged-in user (tester or admin). Returns the user row. */
function require_login(bool $checkCsrf = true): array
{
    $u = current_user();
    if ($u === null) {
        fail('Not logged in', 401);
    }
    if ($checkCsrf) {
        check_csrf();
    }
    return $u;
}

/**
 * Who is acting: the logged-in user, or for the plugin link (read-only) the admin account it
 * belongs to. Null for public listeners.
 */
function acting_user(): ?array
{
    static $u = false;
    if ($u !== false) {
        return $u;
    }
    if (plugin_token_ok()) {
        return $u = plugin_user(); // the account the plugin link belongs to
    }
    return $u = (!empty($_COOKIE[SESSION_COOKIE]) ? current_user() : null);
}

/**
 * The account using the tools (a logged-in user, or the plugin link for GET). fail()s otherwise.
 * Writes check CSRF and are refused for the plugin link. A disabled account may only make the
 * writes listed in $disabledOk (deleting its tracks / account).
 */
function require_member(array $disabledOk = []): array
{
    $isGet = ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'GET';
    if (plugin_token_ok()) {
        if (!$isGet) {
            fail('The plugin link is read-only', 403);
        }
        return plugin_user();
    }
    $u = current_user();
    if ($u === null) {
        fail('Not logged in', 401);
    }
    if (!$isGet) {
        check_csrf();
        if ((int)$u['disabled'] === 1 && !in_array((string)($_POST['action'] ?? ''), $disabledOk, true)) {
            fail('This account is disabled: you can only delete your tracks or your account.', 403);
        }
    }
    return $u;
}

function require_admin(bool $checkCsrf = true): void
{
    if (plugin_token_ok()) {
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
            fail('The plugin link is read-only', 403);
        }
        if (plugin_user()['role'] !== 'admin') {
            fail('Admin only', 403);
        }
        return;
    }
    $u = current_user();
    if ($u === null) {
        fail('Not logged in', 401);
    }
    if ($u['role'] !== 'admin') {
        fail('Admin only', 403);
    }
    if ($checkCsrf) {
        check_csrf();
    }
}

/** The old admin passcode (before accounts). Only setup.php still reads it, to create the admin account. */
function passcode_hash(): string
{
    $fromConfig = (string)config('passcode_hash', '');
    if ($fromConfig !== '') {
        return $fromConfig;
    }
    if (is_file(PASSCODE_FILE)) {
        return trim((string)file_get_contents(PASSCODE_FILE));
    }
    return '';
}

// ----------------------------------------------------------------- accounts

const PASSWORD_MIN = 10;

/** Lower-cased, validated email, or fail(). */
/**
 * Username (stored in users.display_name): shown in the app instead of the email, and accepted at login.
 * 3-30 characters: letters, numbers, spaces and _ - . ' (starting with a letter or number), never an @,
 * so login can tell it from an email. Unique ignoring case (the column's collation). '' = none.
 */
function clean_username($value, ?int $exceptId = null): string
{
    $n = trim(preg_replace('/\s+/u', ' ', (string)$value) ?? '');
    if ($n === '') {
        return '';
    }
    if (mb_strlen($n) < 3 || mb_strlen($n) > 30) {
        fail('Usernames are 3 to 30 characters');
    }
    if (!preg_match("/^[\p{L}\p{N}][\p{L}\p{N} _.'-]*$/u", $n)) {
        fail('Use letters, numbers, spaces and _ - . \' in a username, starting with a letter or number');
    }
    $stmt = db()->prepare('SELECT id FROM users WHERE display_name = ? AND id <> ?');
    $stmt->execute([$n, $exceptId ?? 0]);
    if ($stmt->fetchColumn() !== false) {
        fail('That username is taken');
    }
    return $n;
}

/** Login accepts an email or a username: anything with an @ is an email. */
function user_by_login(string $login): ?array
{
    $login = trim($login);
    if ($login === '' || strlen($login) > 254) {
        return null;
    }
    if (strpos($login, '@') !== false) {
        return user_by_email(strtolower($login));
    }
    $stmt = db()->prepare('SELECT * FROM users WHERE display_name = ?');
    $stmt->execute([preg_replace('/\s+/u', ' ', $login)]);
    $row = $stmt->fetch();
    return $row ?: null;
}

function clean_email($value): string
{
    $e = strtolower(trim((string)$value));
    if ($e === '' || strlen($e) > 254 || filter_var($e, FILTER_VALIDATE_EMAIL) === false) {
        fail('Enter a valid email address');
    }
    return $e;
}

/** Checks a new password, or fail(). bcrypt only uses the first 72 bytes, so longer is refused. */
function check_new_password($value): string
{
    $p = (string)$value;
    if (mb_strlen($p) < PASSWORD_MIN) {
        fail('Password must be at least ' . PASSWORD_MIN . ' characters');
    }
    if (strlen($p) > 72) {
        fail('Password is too long (72 bytes max)');
    }
    return $p;
}

function user_by_email(string $email): ?array
{
    $stmt = db()->prepare('SELECT * FROM users WHERE email = ?');
    $stmt->execute([$email]);
    $row = $stmt->fetch();
    return $row ?: null;
}

function user_public(array $u): array
{
    return [
        'id'            => (int)$u['id'],
        'email'         => $u['email'],
        'username'      => ($u['display_name'] ?? null) ?: null,
        'role'          => $u['role'],
        'plan'          => $u['plan'] ?? 'beta',
        'disabled'      => (bool)$u['disabled'],
        'storage_limit' => $u['storage_limit'] !== null ? (int)$u['storage_limit'] : null,
        'created_at'    => $u['created_at'],
    ];
}

/**
 * Cloudflare Turnstile (bot check) on the account forms: login, signup, forgot, resend.
 * The page sends the widget's token as cf_token; Cloudflare's siteverify says if it's good.
 * Skipped when config turnstile_secret is empty (local testing, self-hosting).
 */
function require_turnstile(): void
{
    $secret = (string)config('turnstile_secret', '');
    if ($secret === '') {
        return;
    }
    $token = (string)($_POST['cf_token'] ?? '');
    if ($token === '' || strlen($token) > 2048) {
        json_out(['error' => 'Please wait for the bot check to finish, then try again.', 'code' => 'turnstile'], 400);
    }
    $body = http_build_query(['secret' => $secret, 'response' => $token, 'remoteip' => client_ip()]);
    $url = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
    $raw = false;
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => $body, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 8]);
        $raw = curl_exec($ch);
    } else {
        $raw = @file_get_contents($url, false, stream_context_create(['http' => [
            'method' => 'POST', 'timeout' => 8, 'content' => $body,
            'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
        ]]));
    }
    $res = is_string($raw) ? json_decode($raw, true) : null;
    if (!is_array($res)) {
        // Cloudflare unreachable: fail closed (the site is behind Cloudflare anyway)
        json_out(['error' => 'Couldn\'t run the bot check just now. Please try again in a minute.', 'code' => 'turnstile'], 503);
    }
    if (empty($res['success'])) {
        json_out(['error' => 'The bot check didn\'t pass. Please try again.', 'code' => 'turnstile'], 403);
    }
}

/** Records an attempt for rate limiting (kind: login, signup, email). */
function note_attempt(string $kind, ?string $email = null): void
{
    db()->prepare('INSERT INTO login_attempts (ip, kind, email) VALUES (?, ?, ?)')->execute([client_ip(), $kind, $email]);
}

/** fail(429) when this IP, or this email, has made too many attempts of a kind recently. */
function rate_limit(string $kind, int $perIp, int $minutes, ?string $email = null, int $perEmail = 0): void
{
    $pdo = db();
    $pdo->exec('DELETE FROM login_attempts WHERE attempted_at < (NOW() - INTERVAL 1 DAY)');
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM login_attempts WHERE kind = ? AND ip = ? AND attempted_at > (NOW() - INTERVAL ? MINUTE)');
    $stmt->execute([$kind, client_ip(), $minutes]);
    if ((int)$stmt->fetchColumn() >= $perIp) {
        fail('Too many attempts. Try again in ' . $minutes . ' minutes.', 429);
    }
    if ($email !== null && $perEmail > 0) {
        $stmt = $pdo->prepare('SELECT COUNT(*) FROM login_attempts WHERE kind = ? AND email = ? AND attempted_at > (NOW() - INTERVAL ? MINUTE)');
        $stmt->execute([$kind, $email, $minutes]);
        if ((int)$stmt->fetchColumn() >= $perEmail) {
            fail('Too many attempts for this account. Try again in ' . $minutes . ' minutes.', 429);
        }
    }
}

/** Makes a one-time email link token; returns the raw token (only its hash is stored). */
function make_email_token(int $userId, string $purpose, int $hours): string
{
    $pdo = db();
    // one live link per purpose: a new email replaces the previous link
    $pdo->prepare('DELETE FROM email_tokens WHERE user_id = ? AND purpose = ? AND used_at IS NULL')->execute([$userId, $purpose]);
    $pdo->exec('DELETE FROM email_tokens WHERE expires_at < (NOW() - INTERVAL 7 DAY)');
    $token = bin2hex(random_bytes(32));
    $pdo->prepare('INSERT INTO email_tokens (user_id, purpose, token_hash, expires_at) VALUES (?, ?, ?, NOW() + INTERVAL ? HOUR)')
        ->execute([$userId, $purpose, hash('sha256', $token), $hours]);
    return $token;
}

/** The token's row if it is valid (right purpose, unused, not expired), else null. */
function find_email_token(string $token, string $purpose): ?array
{
    if (!preg_match('/^[a-f0-9]{64}$/', $token)) {
        return null;
    }
    $stmt = db()->prepare('SELECT * FROM email_tokens WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > NOW()');
    $stmt->execute([hash('sha256', $token), $purpose]);
    $row = $stmt->fetch();
    return $row ?: null;
}

/** Base address for links in emails. From config, never from the request (Host can be forged). */
function app_url(): string
{
    return rtrim((string)config('app_url', 'https://mixhog.app'), '/');
}

/**
 * Sends a plain-text email from noreply@. With config mail_log set (local testing) it is
 * appended to that file instead.
 */
function send_mail(string $to, string $subject, string $body): bool
{
    $from = (string)config('mail_from', 'noreply@mixhog.app');
    $name = (string)config('mail_from_name', 'MixHog');
    $replyTo = (string)config('mail_reply_to', 'mail@mixhog.app');
    $log = (string)config('mail_log', '');
    if ($log !== '') {
        return file_put_contents($log, "To: $to\nSubject: $subject\n\n$body\n-----\n", FILE_APPEND | LOCK_EX) !== false;
    }
    $headers = [
        'From'                      => mb_encode_mimeheader($name) . " <$from>",
        'Reply-To'                  => $replyTo,
        'MIME-Version'              => '1.0',
        'Content-Type'              => 'text/plain; charset=UTF-8',
        'Content-Transfer-Encoding' => '8bit',
    ];
    // -f sets the envelope sender, so SPF checks the mail_from domain
    $ok = mail($to, mb_encode_mimeheader($subject), str_replace("\n", "\r\n", $body), $headers, '-f' . $from);
    if (!$ok) {
        error_log('[mixhog] mail() failed for ' . $to);
    }
    return $ok;
}

function send_confirm_email(array $user): bool
{
    $token = make_email_token((int)$user['id'], 'confirm', 48);
    $link = app_url() . '/api/confirm.php?t=' . $token;
    return send_mail($user['email'], 'Confirm your email', "Hi,\n\nConfirm your email address to finish setting up your account:\n\n$link\n\nThe link works for 48 hours. If you didn't sign up, ignore this email.\n");
}

function send_reset_email(array $user): bool
{
    $token = make_email_token((int)$user['id'], 'reset', 1);
    $link = app_url() . '/api/reset.php?t=' . $token;
    return send_mail($user['email'], 'Reset your password', "Hi,\n\nSomeone (hopefully you) asked to reset the password for this account. Choose a new one here:\n\n$link\n\nThe link works for 1 hour and only once. If it wasn't you, ignore this email: your password hasn't changed.\n");
}

/** Readable beta code, e.g. BETA-7KQM-XW3P-H9TD (no 0/O/1/I/L). */
function make_beta_code(): string
{
    $alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
    $groups = [];
    for ($g = 0; $g < 3; $g++) {
        $s = '';
        for ($i = 0; $i < 4; $i++) {
            $s .= $alphabet[random_int(0, strlen($alphabet) - 1)];
        }
        $groups[] = $s;
    }
    return 'BETA-' . implode('-', $groups);
}

function client_ip(): string
{
    // REMOTE_ADDR only: forwarded headers are trivially spoofable.
    return substr((string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0'), 0, 45);
}

// ----------------------------------------------------------------- projects

/**
 * Which site this request is for. jambi.co.uk (config album_hosts) is the public album player
 * only; every other host (mixhog.app) is the app. Display only, never used for access.
 */
function site_kind(): string
{
    $host = strtolower(preg_replace('/:\d+$/', '', (string)($_SERVER['HTTP_HOST'] ?? '')));
    return in_array($host, (array)config('album_hosts', ['jambi.co.uk', 'www.jambi.co.uk']), true) ? 'album' : 'app';
}

function project_by_id(int $id): ?array
{
    $stmt = db()->prepare('SELECT * FROM projects WHERE id = ?');
    $stmt->execute([$id]);
    $row = $stmt->fetch();
    return $row ?: null;
}

function user_projects(int $userId): array
{
    $stmt = db()->prepare('SELECT * FROM projects WHERE owner_id = ? ORDER BY created_at DESC, id DESC');
    $stmt->execute([$userId]);
    return $stmt->fetchAll();
}

/**
 * The project a request is about.
 * - Members: ?project= / project_id if they own it (anything else is "not found"), else the
 *   project they used last, else their newest. Null if they have none yet.
 * - Everyone else: a published project by id, else the featured project (jambi.co.uk).
 */
function resolve_project(?array $user, bool $write = false): ?array
{
    $id = (int)($_POST['project_id'] ?? $_GET['project'] ?? 0);
    if ($user !== null) {
        if ($id > 0) {
            $p = project_by_id($id);
            $own = $p !== null && (int)$p['owner_id'] === (int)$user['id'];
            // someone else's published project can be viewed, never changed
            if (!$own && ($write || $p === null || $p['visibility'] !== 'published')) {
                fail('Project not found', 404);
            }
            return $p;
        }
        $last = (int)($user['last_project_id'] ?? 0);
        $p = $last > 0 ? project_by_id($last) : null;
        if ($p !== null && (int)$p['owner_id'] === (int)$user['id']) {
            return $p;
        }
        $all = user_projects((int)$user['id']);
        return $all[0] ?? null;
    }
    if ($id > 0) {
        $p = project_by_id($id);
        if ($p === null || $p['visibility'] !== 'published') {
            fail('Project not found', 404);
        }
        return $p;
    }
    $featured = (int)get_setting('featured_project', '0');
    return $featured > 0 ? project_by_id($featured) : null;
}

/** The member's own project for a change (never someone else's), else fail(). */
function require_project(array $user): array
{
    $p = resolve_project($user, true);
    if ($p === null) {
        fail('Create a project first', 409);
    }
    return $p;
}

/** Project fields for the page; the keys match the old album settings the scripts read. */
function project_settings(?array $p): array
{
    if ($p === null) {
        return ['id' => null, 'artist' => '', 'album_title' => '', 'kind' => 'lp', 'allow_downloads' => false,
                'release_mode' => false, 'eq_detail' => 3, 'cover' => null, 'visibility' => 'private', 'storage' => 'cloud'];
    }
    $d = (int)$p['eq_detail'];
    return [
        'id'              => (int)$p['id'],
        'artist'          => (string)$p['artist'],
        'album_title'     => (string)$p['title'],
        'kind'            => $p['kind'],
        'allow_downloads' => (bool)$p['allow_downloads'],
        'release_mode'    => (bool)$p['release_mode'],
        'eq_detail'       => in_array($d, [3, 6, 12, 24], true) ? $d : 3,
        'cover'           => $p['cover'] !== '' ? COVER_URL . '/' . rawurlencode($p['cover']) : null,
        'visibility'      => $p['visibility'],
        'published_at'    => $p['published_at'] ?? null,
        'storage'         => $p['storage'] ?? 'cloud',
    ];
}

/** Published projects, newest first (the landing page and /?view=projects). */
function published_projects(int $limit): array
{
    $stmt = db()->prepare("SELECT p.id, p.title, p.artist, p.kind, p.cover, p.published_at,
                                  (SELECT COUNT(*) FROM tracks t WHERE t.project_id = p.id) AS tracks
                           FROM projects p WHERE p.visibility = 'published'
                           ORDER BY p.published_at DESC, p.id DESC LIMIT " . max(1, min(200, $limit)));
    $stmt->execute();
    return array_map(fn($p) => [
        'id'           => (int)$p['id'],
        'title'        => $p['title'],
        'artist'       => $p['artist'],
        'kind'         => $p['kind'],
        'cover'        => $p['cover'] !== '' ? COVER_URL . '/' . rawurlencode($p['cover']) : null,
        'tracks'       => (int)$p['tracks'],
        'published_at' => $p['published_at'],
    ], $stmt->fetchAll());
}

function projects_list(int $userId): array
{
    $featured = (int)get_setting('featured_project', '0');
    return array_map(fn($p) => [
        'id'       => (int)$p['id'],
        'title'    => $p['title'],
        'artist'   => $p['artist'],
        'kind'     => $p['kind'],
        'featured' => (int)$p['id'] === $featured,
        'visibility' => $p['visibility'],
        'storage'  => $p['storage'] ?? 'cloud',
    ], user_projects($userId));
}

function project_tracks(int $projectId, bool $owner): array
{
    $stmt = db()->prepare('SELECT * FROM tracks WHERE project_id = ? ORDER BY position, id');
    $stmt->execute([$projectId]);
    return array_map(fn($r) => track_public($r, $owner), $stmt->fetchAll());
}

/** Keep the analyses of the current and the previous bounce only (PLAN.md: bounce retention). */
function prune_analyses(int $trackId): void
{
    $stmt = db()->prepare('SELECT id FROM analyses WHERE track_id = ? ORDER BY version DESC');
    $stmt->execute([$trackId]);
    $ids = array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN));
    $old = array_slice($ids, 2);
    if ($old) {
        db()->prepare('DELETE FROM analyses WHERE id IN (' . implode(',', array_fill(0, count($old), '?')) . ')')->execute($old);
    }
}

// ------------------------------------------------------------------ storage
// Audio lives in private/files/u<owner id>/ (not reachable from the web; api/audio.php and
// api/ref.php stream it after an access check). Files from before phase 3 may still be in
// uploads/tracks or private/refs until api/move_files.php has run, so paths fall back there.

function user_dir(int $uid): string
{
    return FILES_DIR . '/u' . $uid;
}

/** Where a track's file is (owner = the project's owner). */
function track_path(array $track, int $ownerId): string
{
    $name = basename((string)$track['filename']);
    $new = user_dir($ownerId) . '/' . $name;
    return is_file($new) ? $new : TRACKS_DIR . '/' . $name;
}

function ref_path(array $ref): string
{
    $name = basename((string)$ref['filename']);
    $new = user_dir((int)$ref['owner_id']) . '/' . $name;
    return is_file($new) ? $new : REFS_DIR . '/' . $name;
}

function unlink_path(string $path): void
{
    if (is_file($path)) {
        @unlink($path);
    }
}

/**
 * Free plan (migration 014): the account's projects, track details and analyses are on the server,
 * so the plugin link works, but the audio stays in the owner's browser (local-store.js, "device
 * audio"). Those tracks and references have filename '' and don't count towards storage.
 */
function device_audio(array $user): bool
{
    return ($user['plan'] ?? 'beta') === 'free';
}

/**
 * Per project (migration 015): a project's audio is kept in the owner's browser when the project is
 * a "this computer" one, or when the account has no cloud storage (free plan) at all.
 */
function project_device(?array $p, array $user): bool
{
    return device_audio($user) || ($p !== null && ($p['storage'] ?? 'cloud') === 'device');
}

/**
 * A device-audio add/replace: the browser keeps the file and sends only its name and size.
 * Returns the same shape as incoming_audio() (no tmp file; store nothing).
 */
function device_file(array $exts, int $maxMb): array
{
    $name = mb_substr(trim((string)($_POST['device_name'] ?? '')), 0, 255);
    $size = (int)($_POST['device_size'] ?? 0);
    $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
    if ($name === '' || !in_array($ext, $exts, true)) {
        fail('Only ' . implode(', ', array_map(fn($e) => '.' . $e, $exts)) . ' files are accepted');
    }
    if ($size <= 0 || $size > $maxMb * 1048576) {
        fail('File must be under ' . $maxMb . ' MB');
    }
    return ['name' => $name, 'size' => $size, 'ext' => $ext];
}

/** Bytes an account uses on the server: its tracks (all projects) + references (device audio doesn't count). */
function storage_used(int $uid): int
{
    $stmt = db()->prepare("SELECT COALESCE((SELECT SUM(t.file_size) FROM tracks t JOIN projects p ON p.id = t.project_id WHERE p.owner_id = ? AND t.filename <> ''), 0)
                                + COALESCE((SELECT SUM(file_size) FROM reference_tracks WHERE owner_id = ? AND filename <> ''), 0)");
    $stmt->execute([$uid, $uid]);
    return (int)$stmt->fetchColumn();
}

/** The newest plugin installer in downloads/ (uploaded by hand after a build), or null. Public. */
function latest_installer(): ?array
{
    $files = glob(WEB_ROOT . '/downloads/*.exe') ?: [];
    if (!$files) {
        return null;
    }
    usort($files, fn($a, $b) => filemtime($b) <=> filemtime($a));
    return [
        // ?v= so a new upload under the same name isn't served from Cloudflare's 4-hour cache
        'url'      => 'downloads/' . rawurlencode(basename($files[0])) . '?v=' . filemtime($files[0]),
        'name'     => basename($files[0]),
        'size'     => filesize($files[0]),
        'modified' => date('Y-m-d', filemtime($files[0])),
    ];
}

function storage_info(array $user): array
{
    if (device_audio($user)) {
        return ['used' => 0, 'limit' => null, 'device' => true]; // app.js shows this browser's storage instead
    }
    return ['used' => storage_used((int)$user['id']), 'limit' => $user['storage_limit'] !== null ? (int)$user['storage_limit'] : null];
}

/** fail(413) if adding $add bytes (and freeing $free) would go over the account's limit. */
function check_quota(array $user, int $add, int $free = 0): void
{
    if ($user['storage_limit'] === null) {
        return;
    }
    $limit = (int)$user['storage_limit'];
    $used = storage_used((int)$user['id']);
    if ($used - $free + $add > $limit) {
        $left = max(0, $limit - $used + $free);
        fail(sprintf('Not enough space: this file is %.1f MB and you have %.1f MB left of %d MB. Delete a track or reference first.',
            $add / 1048576, $left / 1048576, (int)round($limit / 1048576)), 413);
    }
}

/**
 * Deletes an account and everything it owns: projects (tracks, analyses, covers), references,
 * audio files, email links. Used by the admin panel and by "delete my account". Beta codes it
 * used stay, marked as used (the history of who was invited).
 */
function delete_account(int $uid): void
{
    $pdo = db();
    $stmt = $pdo->prepare('SELECT * FROM projects WHERE owner_id = ?');
    $stmt->execute([$uid]);
    foreach ($stmt->fetchAll() as $p) {
        $tracks = $pdo->prepare('SELECT * FROM tracks WHERE project_id = ?');
        $tracks->execute([(int)$p['id']]);
        foreach ($tracks->fetchAll() as $t) {
            unlink_path(track_path($t, $uid));
            $pdo->prepare('DELETE FROM analyses WHERE track_id = ?')->execute([(int)$t['id']]);
        }
        $pdo->prepare('DELETE FROM tracks WHERE project_id = ?')->execute([(int)$p['id']]);
        if ($p['cover'] !== '') {
            unlink_path(COVER_DIR . '/' . basename($p['cover']));
        }
        if ((int)get_setting('featured_project', '0') === (int)$p['id']) {
            $pdo->prepare("DELETE FROM settings WHERE name = 'featured_project'")->execute();
        }
    }
    $pdo->prepare('DELETE FROM projects WHERE owner_id = ?')->execute([$uid]);
    $refs = $pdo->prepare('SELECT * FROM reference_tracks WHERE owner_id = ?');
    $refs->execute([$uid]);
    foreach ($refs->fetchAll() as $r) {
        unlink_path(ref_path($r));
    }
    $pdo->prepare('DELETE FROM reference_tracks WHERE owner_id = ?')->execute([$uid]);
    $pdo->prepare('DELETE FROM email_tokens WHERE user_id = ?')->execute([$uid]);
    $pdo->prepare('DELETE n FROM progress_notes n JOIN progress_blocks b ON b.id = n.block_id JOIN progress_songs s ON s.id = b.song_id WHERE s.owner_id = ?')->execute([$uid]);
    $pdo->prepare('DELETE n FROM progress_notes n JOIN progress_sections x ON x.id = n.section_id JOIN progress_songs s ON s.id = x.song_id WHERE s.owner_id = ?')->execute([$uid]);
    $pdo->prepare('DELETE c FROM progress_cells c JOIN progress_sections x ON x.id = c.section_id JOIN progress_songs s ON s.id = x.song_id WHERE s.owner_id = ?')->execute([$uid]);
    $pdo->prepare('DELETE x FROM progress_sections x JOIN progress_songs s ON s.id = x.song_id WHERE s.owner_id = ?')->execute([$uid]);
    $pdo->prepare('DELETE b FROM progress_blocks b JOIN progress_songs s ON s.id = b.song_id WHERE s.owner_id = ?')->execute([$uid]);
    $pdo->prepare('DELETE FROM progress_songs WHERE owner_id = ?')->execute([$uid]);
    $pdo->prepare('DELETE FROM progress_projects WHERE owner_id = ?')->execute([$uid]);
    $pdo->prepare('DELETE FROM users WHERE id = ?')->execute([$uid]);
    // whatever is left in the folder (stray files from failed uploads), then the folder
    $dir = user_dir($uid);
    foreach (glob($dir . '/*') ?: [] as $f) {
        @unlink($f);
    }
    @rmdir($dir);
    foreach (glob(UPLOAD_TMP_DIR . '/*/meta.json') ?: [] as $m) {
        $meta = json_decode((string)file_get_contents($m), true);
        if (is_array($meta) && (int)($meta['uid'] ?? 0) === $uid) {
            remove_upload_dir(dirname($m));
        }
    }
}

/** Checks the first bytes of a file match its extension (mp3 / wav / flac). */
function audio_magic_ok(string $path, string $ext): bool
{
    $fh = @fopen($path, 'rb');
    $head = $fh ? (string)fread($fh, 12) : '';
    if ($fh) {
        fclose($fh);
    }
    if ($ext === 'mp3') {
        // ID3 tag, or an MPEG audio frame sync (11 set bits)
        return substr($head, 0, 3) === 'ID3' || (strlen($head) >= 2 && ord($head[0]) === 0xFF && (ord($head[1]) & 0xE0) === 0xE0);
    }
    if ($ext === 'wav') {
        return in_array(substr($head, 0, 4), ['RIFF', 'RF64', 'BW64'], true) && substr($head, 8, 4) === 'WAVE';
    }
    return substr($head, 0, 4) === 'fLaC';
}

/**
 * The audio file of this request, checked: a finished chunked upload (upload_id, see
 * api/upload.php) or a plain form upload ($_FILES[$field]). Returns
 * ['tmp_name', 'name', 'size', 'ext', 'assembled'].
 */
function incoming_audio(array $user, string $field, array $exts, int $maxMb): array
{
    $id = (string)($_POST['upload_id'] ?? '');
    if ($id === '') {
        return validated_audio($field, $exts, $maxMb) + ['assembled' => false];
    }
    if (!preg_match('/^[a-f0-9]{32}$/', $id)) {
        fail('Bad upload id');
    }
    $dir = UPLOAD_TMP_DIR . '/' . $id;
    $meta = is_file($dir . '/meta.json') ? json_decode((string)file_get_contents($dir . '/meta.json'), true) : null;
    if (!is_array($meta) || (int)$meta['uid'] !== (int)$user['id']) {
        fail('Upload not found: try again', 404);
    }
    $path = $dir . '/data';
    clearstatcache(true, $path);
    if (!is_file($path) || filesize($path) !== (int)$meta['size']) {
        fail('Upload incomplete: try again');
    }
    if (!in_array($meta['ext'], $exts, true)) {
        fail('Only ' . implode(', ', array_map(fn($e) => '.' . $e, $exts)) . ' files are accepted');
    }
    if ((int)$meta['size'] > $maxMb * 1048576) {
        fail('File must be under ' . $maxMb . ' MB');
    }
    if (!audio_magic_ok($path, $meta['ext'])) {
        fail('That file does not look like a valid ' . strtoupper($meta['ext']));
    }
    return ['tmp_name' => $path, 'name' => (string)$meta['name'], 'size' => (int)$meta['size'], 'ext' => $meta['ext'], 'assembled' => true, 'tmp_dir' => $dir];
}

/** Moves an incoming file into the account's folder; returns the stored file name. */
function store_audio(array $file, int $uid, string $prefix): string
{
    $dir = user_dir($uid);
    if (!is_dir($dir) && !mkdir($dir, 0750, true)) {
        throw new RuntimeException('Cannot create ' . $dir);
    }
    $name = $prefix . '-' . bin2hex(random_bytes(8)) . '.' . $file['ext'];
    $ok = $file['assembled'] ? rename($file['tmp_name'], $dir . '/' . $name) : move_uploaded_file($file['tmp_name'], $dir . '/' . $name);
    if (!$ok) {
        throw new RuntimeException('Could not store upload in ' . $dir);
    }
    @chmod($dir . '/' . $name, 0640);
    if (!empty($file['tmp_dir'])) {
        remove_upload_dir($file['tmp_dir']);
    }
    return $name;
}

function remove_upload_dir(string $dir): void
{
    foreach (glob($dir . '/*') ?: [] as $f) {
        @unlink($f);
    }
    @rmdir($dir);
}

/** Uploads abandoned for a day are deleted. */
function clean_stale_uploads(): void
{
    foreach (glob(UPLOAD_TMP_DIR . '/*', GLOB_ONLYDIR) ?: [] as $dir) {
        if (filemtime($dir) < time() - 86400) {
            remove_upload_dir($dir);
        }
    }
}

const AUDIO_MIME_EXT = ['mp3' => 'audio/mpeg', 'flac' => 'audio/flac', 'wav' => 'audio/wav'];

/**
 * Sends a file with HTTP Range support (seeking; iOS Safari needs 206 responses).
 */
function stream_file(string $path, string $mime, string $cacheControl): void
{
    $size = filesize($path);
    $start = 0;
    $end = $size - 1;
    header('Accept-Ranges: bytes');
    header('Content-Type: ' . $mime);
    header('Cache-Control: ' . $cacheControl);
    header('X-Content-Type-Options: nosniff');
    $range = $_SERVER['HTTP_RANGE'] ?? '';
    if ($range !== '' && preg_match('/^bytes=(\d*)-(\d*)$/', trim($range), $m)) {
        if ($m[1] === '' && $m[2] !== '') {          // last N bytes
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

// ------------------------------------------------------------------ uploads

const AUDIO_MIME = ['mp3' => 'audio/mpeg', 'wav' => 'audio/wav', 'flac' => 'audio/flac'];

/**
 * Validate an uploaded audio file from $_FILES[$field].
 * $exts: allowed extensions (mp3, wav, flac). Checks extension AND magic bytes.
 * Returns the $_FILES entry with an extra 'ext' key.
 */
function validated_audio(string $field, array $exts, int $maxMb): array
{
    if (empty($_FILES[$field]) || !is_array($_FILES[$field])) {
        // An empty $_FILES with a big POST usually means post_max_size was exceeded.
        fail('No file received (it may be larger than the server upload limit)');
    }
    $f = $_FILES[$field];
    if (is_array($f['error'])) {
        fail('Upload one file at a time');
    }
    switch ($f['error']) {
        case UPLOAD_ERR_OK:
            break;
        case UPLOAD_ERR_INI_SIZE:
        case UPLOAD_ERR_FORM_SIZE:
            fail('File is larger than the server upload limit');
        case UPLOAD_ERR_NO_FILE:
            fail('No file selected');
        default:
            fail('Upload failed (code ' . (int)$f['error'] . ')');
    }
    if (!is_uploaded_file($f['tmp_name'])) {
        fail('Invalid upload');
    }
    if ($f['size'] <= 0 || $f['size'] > $maxMb * 1024 * 1024) {
        fail('File must be under ' . $maxMb . ' MB');
    }
    $ext = strtolower(pathinfo((string)$f['name'], PATHINFO_EXTENSION));
    if (!in_array($ext, $exts, true)) {
        fail('Only ' . implode(', ', array_map(fn($e) => '.' . $e, $exts)) . ' files are accepted');
    }
    $fh = fopen($f['tmp_name'], 'rb');
    $head = $fh ? (string)fread($fh, 12) : '';
    if ($fh) {
        fclose($fh);
    }
    if ($ext === 'mp3') {
        // ID3 tag, or an MPEG audio frame sync (11 set bits).
        $ok = substr($head, 0, 3) === 'ID3'
            || (strlen($head) >= 2 && ord($head[0]) === 0xFF && (ord($head[1]) & 0xE0) === 0xE0);
    } elseif ($ext === 'wav') {
        // RIFF/WAVE, or RF64/BW64 for files over 4 GB
        $ok = in_array(substr($head, 0, 4), ['RIFF', 'RF64', 'BW64'], true) && substr($head, 8, 4) === 'WAVE';
    } else {
        $ok = substr($head, 0, 4) === 'fLaC';
    }
    if (!$ok) {
        fail('That file does not look like a valid ' . strtoupper($ext));
    }
    $f['ext'] = $ext;
    return $f;
}

function validated_mp3(string $field): array
{
    return validated_audio($field, ['mp3'], (int)config('max_upload_mb', 60));
}

/** Bounce number from the upload form: 1-6 digits, else null. */
function clean_bounce($value): ?int
{
    $v = trim((string)($value ?? ''));
    return preg_match('/^\d{1,6}$/', $v) ? (int)$v : null;
}

function store_upload(array $file, string $dir, string $prefix, string $ext = 'mp3'): string
{
    if (!is_dir($dir) && !mkdir($dir, 0755, true)) {
        throw new RuntimeException('Cannot create upload dir ' . $dir);
    }
    $name = $prefix . '-' . bin2hex(random_bytes(6)) . '.' . (isset(AUDIO_MIME[$ext]) ? $ext : 'mp3');
    if (!move_uploaded_file($file['tmp_name'], $dir . '/' . $name)) {
        throw new RuntimeException('move_uploaded_file failed for ' . $dir);
    }
    @chmod($dir . '/' . $name, 0644);
    return $name;
}

function safe_unlink(string $dir, ?string $name): void
{
    if ($name === null || $name === '' || basename($name) !== $name) {
        return;
    }
    $path = $dir . '/' . $name;
    if (is_file($path)) {
        @unlink($path);
    }
}

function clean_title($value, int $max = 200): string
{
    $t = trim(preg_replace('/\s+/u', ' ', (string)$value) ?? '');
    if ($t === '') {
        fail('Title is required');
    }
    return mb_substr($t, 0, $max);
}

function clean_duration($value): ?float
{
    if ($value === null || $value === '' || !is_numeric($value)) {
        return null;
    }
    $d = (float)$value;
    return ($d > 0 && $d < 100000) ? round($d, 2) : null;
}

function track_public(array $row, bool $owner = false): array
{
    if ((string)$row['filename'] === '') {
        // free plan: the audio is in the owner's browser; app.js fills url from there (null = not on this device)
        $base = track_public(['filename' => ((string)$row['original_name'] ?: 'audio.mp3')] + $row, $owner);
        return ['url' => null, 'device' => true, 'file' => (string)$row['original_name']] + $base;
    }
    return [
        'id'       => (int)$row['id'],
        'position' => (int)$row['position'],
        'title'    => $row['title'],
        // streamed through PHP: private projects only to their owner (see api/audio.php)
        'url'      => 'api/audio.php?id=' . (int)$row['id'] . '&v=' . (int)$row['version'],
        'format'   => strtolower(pathinfo((string)$row['filename'], PATHINFO_EXTENSION)) ?: 'mp3',
        'duration' => $row['duration_sec'] !== null ? (float)$row['duration_sec'] : null,
        'size'     => (int)$row['file_size'],
        'version'  => (int)$row['version'],
        'updated'  => $row['updated_at'],
        'lyrics'   => isset($row['lyrics']) && $row['lyrics'] !== '' ? $row['lyrics'] : null,
        'waveform' => isset($row['waveform']) && $row['waveform'] !== '' ? json_decode($row['waveform'], true) : null,
    ] + ($owner ? ['bounce' => isset($row['bounce']) ? (int)$row['bounce'] : null] : []);
}

function renumber_positions(int $projectId): void
{
    $stmt = db()->prepare('SELECT id FROM tracks WHERE project_id = ? ORDER BY position, id');
    $stmt->execute([$projectId]);
    $upd = db()->prepare('UPDATE tracks SET position = ? WHERE id = ?');
    foreach ($stmt->fetchAll(PDO::FETCH_COLUMN) as $i => $id) {
        $upd->execute([$i + 1, $id]);
    }
}

/**
 * Validate a waveform peaks payload: JSON array of 100–4000 ints 0–255. Returns JSON or null.
 */
function clean_waveform($value): ?string
{
    if (!is_string($value) || $value === '' || strlen($value) > 20000) {
        return null;
    }
    $arr = json_decode($value, true);
    if (!is_array($arr) || count($arr) < 100 || count($arr) > 4000) {
        return null;
    }
    $out = [];
    foreach ($arr as $v) {
        $out[] = max(0, min(255, (int)$v));
    }
    return json_encode($out);
}

/**
 * Validate an uploaded cover image (JPEG/PNG/WebP, max 5 MB). Returns [file, extension].
 */
function validated_image(string $field): array
{
    if (empty($_FILES[$field]) || !is_array($_FILES[$field]) || is_array($_FILES[$field]['error'])) {
        fail('No image received');
    }
    $f = $_FILES[$field];
    if ($f['error'] !== UPLOAD_ERR_OK || !is_uploaded_file($f['tmp_name'])) {
        fail('Image upload failed');
    }
    if ($f['size'] <= 0 || $f['size'] > 5 * 1024 * 1024) {
        fail('Cover must be under 5 MB');
    }
    $info = @getimagesize($f['tmp_name']);
    $types = [IMAGETYPE_JPEG => 'jpg', IMAGETYPE_PNG => 'png', IMAGETYPE_WEBP => 'webp'];
    if (!$info || !isset($types[$info[2]])) {
        fail('Cover must be a JPEG, PNG or WebP image');
    }
    return [$f, $types[$info[2]]];
}
