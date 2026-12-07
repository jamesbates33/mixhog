<?php
// GET ?id=N  ->  the track (MP3 or FLAC) as an attachment, if its project allows downloads (always for the owner).
require __DIR__ . '/_bootstrap.php';
require_method('GET');

$stmt = db()->prepare('SELECT * FROM tracks WHERE id = ?');
$stmt->execute([(int)($_GET['id'] ?? 0)]);
$track = $stmt->fetch();
$project = $track ? project_by_id((int)$track['project_id']) : null;
if (!$track || !$project) {
    fail('Not found', 404);
}
$user = acting_user();
$owner = $user !== null && (int)$project['owner_id'] === (int)$user['id'];
$public = $project['visibility'] === 'published' || (int)$project['id'] === (int)get_setting('featured_project', '0');
if (!$owner && !($public && $project['allow_downloads'])) {
    fail($public ? 'Downloads are disabled' : 'Not found', $public ? 403 : 404);
}
$path = track_path($track, (int)$project['owner_id']);
if (!is_file($path)) {
    fail('File missing', 404);
}

$ext = strtolower(pathinfo($path, PATHINFO_EXTENSION)) ?: 'mp3';
$name = sprintf('%02d. %s%s.%s', (int)$track['position'], $project['artist'] !== '' ? $project['artist'] . ' - ' : '', $track['title'], $ext);
$ascii = preg_replace('/[^A-Za-z0-9 ._()\'-]/', '', $name) ?: 'track.' . $ext;

header('Content-Type: ' . (AUDIO_MIME_EXT[$ext] ?? 'application/octet-stream'));
header('Content-Length: ' . filesize($path));
header('Content-Disposition: attachment; filename="' . $ascii . '"; filename*=UTF-8\'\'' . rawurlencode($name));
header('X-Content-Type-Options: nosniff');
header('Cache-Control: private, max-age=0');
readfile($path);
