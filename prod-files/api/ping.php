<?php
// Anonymous usage counter (PLAN.md: usage stats). POST event=<name> [n=<count>] [msg=<js error>]
// Sent with navigator.sendBeacon; always answers 204 and never says why a ping was dropped.
// Stored: daily counts per event, and today's uniques. A unique is a hash of IP + user agent
// with a random salt that changes every day; the salt and the hashes are deleted the next day,
// so no IP is kept and nobody can be followed from one day to the next. No cookies.
// The admin's own use isn't counted.
require __DIR__ . '/_bootstrap.php';

const USAGE_EVENTS = [
    'open_local', 'open_account',            // the app opened in local mode / logged in (one a page load)
    'local_project', 'project',              // a project created on this device / in an account
    'tracks_added', 'analysis', 'ref_added', // n tracks; a track analysed and saved; a reference
    'album_view', 'compare',                 // the Album / Compare tabs opened
    'plugin_download', 'signup', 'js_error',
];
const USAGE_DAILY_LIMIT = 300; // pings per visitor per day; past that they're ignored

function usage_done(): void
{
    http_response_code(204);
    exit;
}

/** Script error messages without anything that could identify a person or their files. */
function clean_error(string $m): string
{
    $m = preg_replace('~\b(?:https?|blob|file|data):\S*~i', '<url>', $m) ?? '';
    $m = preg_replace('~"[^"]*"|“[^”]*”|\'[^\']*\'~u', '…', $m) ?? '';      // quoted text: titles, file names
    $m = preg_replace('~\S+\.(?:mp3|wav|flac|aiff?|png|jpe?g|webp)\b~i', '<file>', $m) ?? '';
    $m = preg_replace('~[\w.+-]+@[\w-]+\.[\w.]+~', '<email>', $m) ?? '';
    return mb_substr(trim(preg_replace('/\s+/u', ' ', $m) ?? ''), 0, 200);
}

/** Today's salt; a new one each day, and the old day's hashes are deleted with it. */
function usage_salt(string $day): string
{
    $s = json_decode(get_setting('usage_salt', ''), true);
    if (is_array($s) && ($s['day'] ?? '') === $day && is_string($s['salt'] ?? null)) {
        return $s['salt'];
    }
    $salt = bin2hex(random_bytes(16));
    set_setting('usage_salt', json_encode(['day' => $day, 'salt' => $salt]));
    db()->prepare('DELETE FROM usage_seen WHERE day < ?')->execute([$day]);
    // error messages are only useful for a while
    db()->prepare('DELETE FROM usage_errors WHERE day < ?')->execute([date('Y-m-d', strtotime('-90 days'))]);
    return $salt;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    usage_done();
}
$event = (string)($_POST['event'] ?? '');
if (!in_array($event, USAGE_EVENTS, true)) {
    usage_done();
}
try {
    // only look up the login if there already is one: starting a session would set a cookie
    $u = empty($_COOKIE[SESSION_COOKIE]) ? null : current_user();
    if ($u !== null && $u['role'] === 'admin') {
        usage_done();
    }
    $day = date('Y-m-d');
    $hash = substr(hash('sha256', usage_salt($day) . '|' . client_ip() . '|' . substr((string)($_SERVER['HTTP_USER_AGENT'] ?? ''), 0, 300), true), 0, 16);
    $pdo = db();

    // rate limit: every ping counts towards the visitor's '*' row
    $pdo->prepare('INSERT INTO usage_seen (day, event, hash, hits) VALUES (?, \'*\', ?, 1) ON DUPLICATE KEY UPDATE hits = hits + 1')->execute([$day, $hash]);
    $stmt = $pdo->prepare('SELECT hits FROM usage_seen WHERE day = ? AND event = \'*\' AND hash = ?');
    $stmt->execute([$day, $hash]);
    if ((int)$stmt->fetchColumn() > USAGE_DAILY_LIMIT) {
        usage_done();
    }

    // first time today for this visitor and event = a new unique
    $ins = $pdo->prepare('INSERT IGNORE INTO usage_seen (day, event, hash, hits) VALUES (?, ?, ?, 1)');
    $ins->execute([$day, $event, $hash]);
    $isNew = $ins->rowCount() > 0;
    $n = $event === 'tracks_added' ? max(1, min(50, (int)($_POST['n'] ?? 1))) : 1;
    $pdo->prepare('INSERT INTO usage_daily (day, event, count, uniques) VALUES (?, ?, ?, ?)
                   ON DUPLICATE KEY UPDATE count = count + VALUES(count), uniques = uniques + VALUES(uniques)')
        ->execute([$day, $event, $n, $isNew ? 1 : 0]);

    if ($event === 'js_error') {
        $msg = clean_error((string)($_POST['msg'] ?? ''));
        if ($msg !== '') {
            $pdo->prepare('INSERT INTO usage_errors (day, message, count) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE count = count + 1')->execute([$day, $msg]);
        }
    }
} catch (Throwable $e) {
    // stats must never break anything (e.g. migration 013 not run yet)
}
usage_done();
