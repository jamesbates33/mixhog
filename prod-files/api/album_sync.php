<?php
// The album site (jambi.co.uk, its own private repo jambi-album-site) copies the featured project from
// here: its admin panel has a Sync button that fetches this manifest, then each new or changed file.
//
//   GET  + header X-MixHog-Album-Key              -> manifest of the featured project
//   GET  ?track=N  + key                          -> that track's audio (featured project only)
//   GET  ?cover=1  + key                          -> the cover image
//   POST action=make_key   (admin, logged in)     -> a new album key, shown once (replaces the old one)
//   POST action=revoke     (admin, logged in)     -> no key: syncing stops working
//
// The key is read-only and reaches only the featured project. Only its SHA-256 is stored
// (setting album_key_hash). Format: MIXHOGALBUM1.<base64url of this site's address>.<token>
require __DIR__ . '/_bootstrap.php';

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
    $user = require_login();
    if ($user['role'] !== 'admin') {
        fail('Only the admin can do that', 403);
    }
    switch ((string)($_POST['action'] ?? '')) {
        case 'make_key':
            $token = bin2hex(random_bytes(24));
            set_setting('album_key_hash', hash('sha256', $token));
            set_setting('album_key_created', date('Y-m-d H:i:s'));
            $site = rtrim(strtr(base64_encode(app_url()), '+/', '-_'), '=');
            json_out(['ok' => true, 'key' => 'MIXHOGALBUM1.' . $site . '.' . $token]);
        case 'revoke':
            db()->prepare("DELETE FROM settings WHERE name IN ('album_key_hash', 'album_key_created')")->execute();
            json_out(['ok' => true]);
        default:
            fail('Unknown action');
    }
}
if (!in_array($_SERVER['REQUEST_METHOD'] ?? 'GET', ['GET', 'HEAD'], true)) {
    fail('Method not allowed', 405);
}

// ---- the album key
rate_limit('album', 40, 15);
$sent = $_SERVER['HTTP_X_MIXHOG_ALBUM_KEY'] ?? '';
$hash = get_setting('album_key_hash', '');
if ($hash === '' || !is_string($sent) || strlen($sent) < 32 || strlen($sent) > 128 || !hash_equals($hash, hash('sha256', $sent))) {
    note_attempt('album');
    fail('That album key isn\'t valid any more: make a new one on MixHog (Settings → This project).', 403);
}
header('Cache-Control: private, no-store');

$project = project_by_id((int)get_setting('featured_project', '0'));
if (!$project) {
    fail('No project is set to show on jambi.co.uk. Open the album on MixHog and click "Show on jambi.co.uk" in Settings.', 404);
}
$owner = (int)$project['owner_id'];
$stmt = db()->prepare('SELECT * FROM tracks WHERE project_id = ? ORDER BY position, id');
$stmt->execute([(int)$project['id']]);
$tracks = $stmt->fetchAll();
$coverPath = $project['cover'] !== '' ? COVER_DIR . '/' . basename($project['cover']) : '';

// ---- one file
if (isset($_GET['track'])) {
    foreach ($tracks as $t) {
        if ((int)$t['id'] === (int)$_GET['track'] && (string)$t['filename'] !== '') {
            $path = track_path($t, $owner);
            if (is_file($path)) {
                $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
                stream_file($path, AUDIO_MIME_EXT[$ext] ?? 'application/octet-stream', 'private, no-store');
            }
        }
    }
    fail('Not found', 404);
}
if (isset($_GET['cover'])) {
    if ($coverPath === '' || !is_file($coverPath)) {
        fail('Not found', 404);
    }
    $ext = strtolower(pathinfo($coverPath, PATHINFO_EXTENSION));
    $mime = ['jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp'][$ext] ?? 'application/octet-stream';
    stream_file($coverPath, $mime, 'private, no-store');
}

// ---- the manifest
$list = [];
foreach ($tracks as $t) {
    $path = (string)$t['filename'] !== '' ? track_path($t, $owner) : '';
    $ok = $path !== '' && is_file($path);
    $list[] = [
        'id'        => (int)$t['id'],
        'position'  => (int)$t['position'],
        'title'     => $t['title'],
        'bounce'    => $t['bounce'] !== null ? (int)$t['bounce'] : null,
        'duration'  => $t['duration_sec'] !== null ? (float)$t['duration_sec'] : null,
        'version'   => (int)$t['version'],
        // false = the audio is only in the owner's browser ("this computer" project) or missing
        'available' => $ok,
        'format'    => $ok ? strtolower(pathinfo($path, PATHINFO_EXTENSION)) : null,
        'size'      => $ok ? (int)filesize($path) : 0,
        'waveform'  => isset($t['waveform']) && $t['waveform'] !== '' ? json_decode($t['waveform'], true) : null,
    ];
}
json_out([
    'ok'      => true,
    'project' => [
        'id'     => (int)$project['id'],
        'title'  => $project['title'],
        'artist' => $project['artist'],
        'kind'   => $project['kind'],
        'storage' => $project['storage'] ?? 'cloud',
        'cover'  => $coverPath !== '' && is_file($coverPath)
            ? ['format' => strtolower(pathinfo($coverPath, PATHINFO_EXTENSION)), 'size' => (int)filesize($coverPath), 'name' => basename($coverPath)]
            : null,
    ],
    'tracks'  => $list,
]);
