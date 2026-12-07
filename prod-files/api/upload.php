<?php
// Chunked uploads (big WAV/FLAC files; Cloudflare refuses requests over 100 MB).
//   POST action=init  name, size, kind (track|ref)  -> { upload_id, chunk }   checks type, size and space
//   POST action=chunk upload_id, offset, chunk (file)  -> { received }        chunks in order
//   POST action=abort upload_id
// Then call admin.php (add_track / replace_file / add_ref) with upload_id instead of a file.
require __DIR__ . '/_bootstrap.php';
require_method('POST');
$user = require_member();

const CHUNK_BYTES = 8 * 1048576;

switch ((string)($_POST['action'] ?? '')) {
    case 'init': {
        if (device_audio($user)) {
            fail('On the free plan your audio stays in your browser: reload the page and try again.', 409);
        }
        $name = mb_substr(trim((string)($_POST['name'] ?? '')), 0, 255);
        $size = (int)($_POST['size'] ?? 0);
        $kind = ($_POST['kind'] ?? '') === 'ref' ? 'ref' : 'track';
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        // WAV is converted to FLAC in the browser first
        if (!in_array($ext, ['mp3', 'flac'], true)) {
            fail('Only MP3 and FLAC can be uploaded (WAV is converted to FLAC first)');
        }
        $maxMb = (int)config($kind === 'ref' ? 'max_ref_mb' : 'max_track_mb', 400);
        if ($size <= 0 || $size > $maxMb * 1048576) {
            fail('File must be under ' . $maxMb . ' MB');
        }
        // replacing a track frees its old file
        $free = 0;
        if ($kind === 'track' && (int)($_POST['replace_id'] ?? 0) > 0) {
            $stmt = db()->prepare('SELECT t.file_size FROM tracks t JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND p.owner_id = ?');
            $stmt->execute([(int)$_POST['replace_id'], (int)$user['id']]);
            $free = (int)$stmt->fetchColumn();
        }
        check_quota($user, $size, $free);
        clean_stale_uploads();
        $id = bin2hex(random_bytes(16));
        $dir = UPLOAD_TMP_DIR . '/' . $id;
        if (!mkdir($dir, 0750, true)) {
            throw new RuntimeException('Cannot create ' . $dir);
        }
        file_put_contents($dir . '/meta.json', json_encode(['uid' => (int)$user['id'], 'name' => $name, 'size' => $size, 'ext' => $ext, 'kind' => $kind, 'created' => time()]));
        touch($dir . '/data');
        json_out(['ok' => true, 'upload_id' => $id, 'chunk' => CHUNK_BYTES]);
    }

    case 'chunk': {
        $id = (string)($_POST['upload_id'] ?? '');
        if (!preg_match('/^[a-f0-9]{32}$/', $id)) {
            fail('Bad upload id');
        }
        $dir = UPLOAD_TMP_DIR . '/' . $id;
        $meta = is_file($dir . '/meta.json') ? json_decode((string)file_get_contents($dir . '/meta.json'), true) : null;
        if (!is_array($meta) || (int)$meta['uid'] !== (int)$user['id']) {
            fail('Upload not found: start again', 404);
        }
        $f = $_FILES['chunk'] ?? null;
        if (!$f || is_array($f['error']) || $f['error'] !== UPLOAD_ERR_OK || !is_uploaded_file($f['tmp_name'])) {
            fail('Chunk missing');
        }
        $path = $dir . '/data';
        clearstatcache(true, $path);
        $have = filesize($path);
        $offset = (int)($_POST['offset'] ?? -1);
        if ($offset !== $have) {
            json_out(['error' => 'Out of order', 'received' => $have], 409);
        }
        if ($f['size'] <= 0 || $f['size'] > CHUNK_BYTES || $have + $f['size'] > (int)$meta['size']) {
            fail('Bad chunk size');
        }
        $in = fopen($f['tmp_name'], 'rb');
        $out = fopen($path, 'ab');
        stream_copy_to_stream($in, $out);
        fclose($in);
        fclose($out);
        clearstatcache(true, $path);
        json_out(['ok' => true, 'received' => filesize($path)]);
    }

    case 'abort': {
        $id = (string)($_POST['upload_id'] ?? '');
        $dir = UPLOAD_TMP_DIR . '/' . $id;
        if (preg_match('/^[a-f0-9]{32}$/', $id) && is_file($dir . '/meta.json')) {
            $meta = json_decode((string)file_get_contents($dir . '/meta.json'), true);
            if (is_array($meta) && (int)$meta['uid'] === (int)$user['id']) {
                remove_upload_dir($dir);
            }
        }
        json_out(['ok' => true]);
    }

    default:
        fail('Unknown action');
}
