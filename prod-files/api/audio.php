<?php
// GET ?id=N[&v=version]  ->  a track's audio, with Range support.
// Private projects: only their owner (or the owner's plugin link). The featured project
// (jambi.co.uk) and published projects: anyone.
require __DIR__ . '/_bootstrap.php';
if (!in_array($_SERVER['REQUEST_METHOD'] ?? 'GET', ['GET', 'HEAD'], true)) {
    fail('Method not allowed', 405);
}

$stmt = db()->prepare('SELECT t.*, p.owner_id, p.visibility FROM tracks t JOIN projects p ON p.id = t.project_id WHERE t.id = ?');
$stmt->execute([(int)($_GET['id'] ?? 0)]);
$track = $stmt->fetch();
if (!$track) {
    fail('Not found', 404);
}
$public = $track['visibility'] === 'published' || (int)$track['project_id'] === (int)get_setting('featured_project', '0');
$user = $public ? null : acting_user();
if (!$public && ($user === null || (int)$user['id'] !== (int)$track['owner_id'])) {
    fail('Not found', 404);
}
$path = track_path($track, (int)$track['owner_id']);
if (!is_file($path)) {
    fail('File missing', 404);
}
$ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
// the URL carries ?v=version, so public audio can be cached; private audio never
stream_file($path, AUDIO_MIME_EXT[$ext] ?? 'application/octet-stream', $public ? 'public, max-age=86400' : 'private, no-store');
