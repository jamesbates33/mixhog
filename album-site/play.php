<?php
// GET ?id=N&v=version[&dl=1]  ->  a track's audio, with Range support (dl=1: as a download, if allowed)
// GET ?cover=1                ->  the cover image
// Hidden tracks are never served. Files are named by version, so they can be cached for a long time.
require __DIR__ . '/album-lib.php';

if (!in_array($_SERVER['REQUEST_METHOD'] ?? 'GET', ['GET', 'HEAD'], true)) {
    fail('Method not allowed', 405);
}
$album = album();
if (!$album) {
    fail('Not found', 404);
}

if (isset($_GET['cover'])) {
    $name = $album['cover']['file'] ?? '';
    $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
    if ($name === '' || !is_file(file_path($name)) || !isset(IMAGE_TYPES[$ext])) {
        fail('Not found', 404);
    }
    stream_file(file_path($name), IMAGE_TYPES[$ext], 'public, max-age=31536000, immutable');
}

$pub = public_album();
$id = (int)($_GET['id'] ?? 0);
foreach ($pub['tracks'] as $t) {
    if ($t['id'] !== $id) {
        continue;
    }
    foreach ($album['tracks'] as $src) {
        if ((int)$src['id'] === $id) {
            $path = file_path($src['file']);
            $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
            $name = null;
            if (!empty($_GET['dl'])) {
                if ($t['download'] === null) {
                    fail('Downloads are off for this track', 403);
                }
                $name = $t['n'] . '. ' . ($album['artist'] !== '' ? $album['artist'] . ' - ' : '') . $t['title'] . '.' . $ext;
                $name = str_replace(['/', '\\', '"', "\0"], '-', $name);
            }
            stream_file($path, AUDIO_TYPES[$ext] ?? 'application/octet-stream', 'public, max-age=86400', $name);
        }
    }
}
fail('Not found', 404);
