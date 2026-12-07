<?php
// Stream one of your own reference tracks (private storage), with Range support.
require __DIR__ . '/_bootstrap.php';
if (!in_array($_SERVER['REQUEST_METHOD'] ?? 'GET', ['GET', 'HEAD'], true)) {
    fail('Method not allowed', 405);
}
$user = require_member();

$stmt = db()->prepare('SELECT * FROM reference_tracks WHERE id = ? AND owner_id = ?');
$stmt->execute([(int)($_GET['id'] ?? 0), (int)$user['id']]);
$ref = $stmt->fetch();
if (!$ref) {
    fail('Not found', 404);
}
$path = ref_path($ref);
if (!is_file($path)) {
    fail('File missing', 404);
}
stream_file($path, AUDIO_MIME_EXT[strtolower(pathinfo($path, PATHINFO_EXTENSION))] ?? 'audio/mpeg', 'private, no-store');
