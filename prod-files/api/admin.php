<?php
// Members' tools, always scoped to the account's own projects, tracks and references.
// GET ?action=refs|plugin|analyses [&project=]   POST action=... [project_id=]
// The plugin link may GET (it acts as the admin account). Disabled accounts may only delete.
require __DIR__ . '/_bootstrap.php';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$user = require_member(['delete_track', 'delete_project', 'select_project']);
$uid = (int)$user['id'];
$isAdmin = $user['role'] === 'admin';
$device = device_audio($user); // free plan: audio stays in the browser, only its details come here (references; tracks follow their project)
$pdo = db();

/** A track in one of this account's projects, else 404. */
function find_track(int $id, int $uid): array
{
    $stmt = db()->prepare('SELECT t.* FROM tracks t JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND p.owner_id = ?');
    $stmt->execute([$id, $uid]);
    $row = $stmt->fetch();
    if (!$row) {
        fail('Track not found', 404);
    }
    return $row;
}

function list_refs(int $uid): array
{
    // the plugin can only load references stored on the server (not ones kept in a browser)
    $stmt = db()->prepare('SELECT id, title, filename, original_name, file_size, created_at FROM reference_tracks WHERE owner_id = ?'
        . (plugin_token_ok() ? " AND filename <> ''" : '') . ' ORDER BY title');
    $stmt->execute([$uid]);
    return array_map(function ($r) {
        $onDevice = $r['filename'] === '';
        $ext = strtolower(pathinfo($onDevice ? $r['original_name'] : $r['filename'], PATHINFO_EXTENSION));
        return ($onDevice ? ['url' => null, 'device' => true] : []) + [
            'id'     => (int)$r['id'],
            'title'  => $r['title'],
            'file'   => $r['original_name'],
            'size'   => (int)$r['file_size'],
            'format' => $ext,
            'mime'   => AUDIO_MIME[$ext] ?? 'audio/mpeg',
            'url'    => 'api/ref.php?id=' . (int)$r['id'],
            'added'  => $r['created_at'],
        ];
    }, $stmt->fetchAll());
}

/** Store the bounce number (the trailing number in the uploaded file name). */
function set_bounce(int $id, $value): void
{
    db()->prepare('UPDATE tracks SET bounce = ? WHERE id = ?')->execute([clean_bounce($value), $id]);
}

/** This account's plugin link status + the newest installer in downloads/ (uploaded by hand after a build). */
function plugin_info(array $user): array
{
    $dl = latest_installer();
    $stmt = db()->prepare('SELECT plugin_token_hash, plugin_token_created FROM users WHERE id = ?');
    $stmt->execute([(int)$user['id']]);
    $t = $stmt->fetch() ?: [];
    return ['linked' => !empty($t['plugin_token_hash']), 'linked_at' => $t['plugin_token_created'] ?? null, 'download' => $dl];
}

/** Projects waiting for approval, plus everything published (for take-downs). */
function publish_requests(): array
{
    $rows = db()->query("SELECT p.id, p.title, p.artist, p.kind, p.visibility, p.publish_requested_at, p.published_at, u.email,
                                (SELECT COUNT(*) FROM tracks t WHERE t.project_id = p.id) AS tracks
                         FROM projects p JOIN users u ON u.id = p.owner_id
                         WHERE p.visibility IN ('requested', 'published')
                         ORDER BY p.visibility = 'requested' DESC, COALESCE(p.publish_requested_at, p.published_at) DESC")->fetchAll();
    return array_map(fn($r) => [
        'id' => (int)$r['id'], 'title' => $r['title'], 'artist' => $r['artist'], 'kind' => $r['kind'],
        'status' => $r['visibility'], 'requested_at' => $r['publish_requested_at'], 'published_at' => $r['published_at'],
        'email' => $r['email'], 'tracks' => (int)$r['tracks'],
    ], $rows);
}

function admin_only(bool $isAdmin): void
{
    if (!$isAdmin) {
        fail('Admin only', 403);
    }
}

/** Removes a project's tracks (files + analyses) and cover, then the project. */
function delete_project_files(array $p): void
{
    $pdo = db();
    $stmt = $pdo->prepare('SELECT id, filename FROM tracks WHERE project_id = ?');
    $stmt->execute([(int)$p['id']]);
    foreach ($stmt->fetchAll() as $t) {
        $pdo->prepare('DELETE FROM analyses WHERE track_id = ?')->execute([(int)$t['id']]);
        unlink_path(track_path($t, (int)$p['owner_id']));
    }
    $pdo->prepare('DELETE FROM tracks WHERE project_id = ?')->execute([(int)$p['id']]);
    safe_unlink(COVER_DIR, $p['cover']);
    $pdo->prepare('DELETE FROM projects WHERE id = ?')->execute([(int)$p['id']]);
}

if ($method === 'GET') {
    $action = $_GET['action'] ?? '';
    if ($action === 'refs') {
        json_out(['refs' => list_refs($uid)]);
    }
    if ($action === 'plugin') {
        // the plugin calls this to check a new link code works
        json_out(plugin_info($user));
    }
    if ($action === 'analyses') {
        // saved analyses of the project's tracks (own projects only); optional ?track_id=
        $project = resolve_project($user, true);
        if ($project === null) {
            json_out(['analyses' => []]);
        }
        $tid = (int)($_GET['track_id'] ?? 0);
        $sql = 'SELECT a.track_id, a.version, a.summary, a.created_at FROM analyses a JOIN tracks t ON t.id = a.track_id
                WHERE t.project_id = ?' . ($tid ? ' AND a.track_id = ?' : '') . ' ORDER BY a.track_id, a.version';
        $stmt = $pdo->prepare($sql);
        $stmt->execute($tid ? [(int)$project['id'], $tid] : [(int)$project['id']]);
        $rows = array_map(fn($r) => [
            'track_id' => (int)$r['track_id'],
            'version'  => (int)$r['version'],
            'summary'  => json_decode($r['summary'], true),
            'created'  => $r['created_at'],
        ], $stmt->fetchAll());
        json_out(['analyses' => $rows]);
    }
    fail('Unknown action');
}

if ($method !== 'POST') {
    fail('Method not allowed', 405);
}

$action = (string)($_POST['action'] ?? '');
$tracksOf = fn(array $p) => project_tracks((int)$p['id'], true);

switch ($action) {

    // ------------------------------------------------------------- projects

    case 'create_project': {
        $title = clean_title($_POST['title'] ?? '', 150);
        $artist = mb_substr(trim(preg_replace('/\s+/u', ' ', (string)($_POST['artist'] ?? '')) ?? ''), 0, 100);
        $kind = ($_POST['kind'] ?? 'lp') === 'ep' ? 'ep' : 'lp';
        if ((int)$pdo->query('SELECT COUNT(*) FROM projects WHERE owner_id = ' . $uid)->fetchColumn() >= 50) {
            fail('That\'s a lot of projects: delete one first');
        }
        // where its audio goes: free accounts always this browser; cloud accounts choose
        $storage = $device || ($_POST['storage'] ?? '') === 'device' ? 'device' : 'cloud';
        $pdo->prepare('INSERT INTO projects (owner_id, title, artist, kind, storage) VALUES (?, ?, ?, ?, ?)')->execute([$uid, $title, $artist, $kind, $storage]);
        $id = (int)$pdo->lastInsertId();
        $pdo->prepare('UPDATE users SET last_project_id = ? WHERE id = ?')->execute([$id, $uid]);
        json_out(['storage' => storage_info($user), 'ok' => true, 'project_id' => $id, 'projects' => projects_list($uid)]);
    }

    case 'select_project': {
        $p = require_project($user);
        $pdo->prepare('UPDATE users SET last_project_id = ? WHERE id = ?')->execute([(int)$p['id'], $uid]);
        json_out(['storage' => storage_info($user), 'ok' => true, 'project_id' => (int)$p['id']]);
    }

    case 'delete_project': {
        $p = require_project($user);
        if (trim((string)($_POST['confirm'] ?? '')) !== $p['title']) {
            fail('Type the project title to confirm');
        }
        delete_project_files($p);
        if ((int)get_setting('featured_project', '0') === (int)$p['id']) {
            $pdo->prepare("DELETE FROM settings WHERE name = 'featured_project'")->execute();
        }
        $pdo->prepare('UPDATE users SET last_project_id = NULL WHERE id = ? AND last_project_id = ?')->execute([$uid, (int)$p['id']]);
        json_out(['storage' => storage_info($user), 'ok' => true, 'projects' => projects_list($uid)]);
    }

    // ------------------------------------------------------------ publishing
    // Owners ask; the admin approves (their own projects publish straight away). Published
    // projects get a public page and are listed on the app's landing page. References never show.

    case 'request_publish': {
        $p = require_project($user);
        if ($device) {
            fail('Publishing needs the audio on our server, which comes with the cloud plans (coming soon). On the free plan your audio stays in your browser.', 403);
        }
        if (($_POST['rights'] ?? '') !== '1') {
            fail('Confirm you own or have the rights to publish this music');
        }
        if ($p['visibility'] === 'published') {
            fail('Already published');
        }
        if ($isAdmin) {
            $pdo->prepare("UPDATE projects SET visibility = 'published', published_at = NOW(), publish_requested_at = NULL WHERE id = ?")->execute([(int)$p['id']]);
        } else {
            $pdo->prepare("UPDATE projects SET visibility = 'requested', publish_requested_at = NOW() WHERE id = ?")->execute([(int)$p['id']]);
            send_mail((string)config('admin_notify', 'mail@mixhog.app'), 'Publish request: ' . $p['title'],
                "{$user['email']} asked to publish \"{$p['title']}\"" . ($p['artist'] !== '' ? " by {$p['artist']}" : '') . ".\n\n"
                . "Review it in Settings → Publish requests:\n" . app_url() . "/\n");
        }
        json_out(['storage' => storage_info($user), 'ok' => true, 'settings' => project_settings(project_by_id((int)$p['id'])), 'projects' => projects_list($uid)]);
    }

    case 'unpublish': {
        // the owner can always take a project down (or withdraw a request)
        $p = require_project($user);
        $pdo->prepare("UPDATE projects SET visibility = 'private', publish_requested_at = NULL, published_at = NULL WHERE id = ?")->execute([(int)$p['id']]);
        json_out(['storage' => storage_info($user), 'ok' => true, 'settings' => project_settings(project_by_id((int)$p['id'])), 'projects' => projects_list($uid)]);
    }

    case 'publish_requests': {
        admin_only($isAdmin);
        json_out(['ok' => true, 'requests' => publish_requests()]);
    }

    case 'review_publish': {
        // admin: approve or reject someone's request, or take down any published project
        admin_only($isAdmin);
        $p = project_by_id((int)($_POST['id'] ?? 0));
        if ($p === null) {
            fail('Project not found', 404);
        }
        $decision = (string)($_POST['decision'] ?? '');
        $owner = $pdo->prepare('SELECT email FROM users WHERE id = ?');
        $owner->execute([(int)$p['owner_id']]);
        $ownerEmail = (string)$owner->fetchColumn();
        if ($decision === 'approve') {
            if ($p['visibility'] !== 'requested') {
                fail('That project has no publish request');
            }
            $pdo->prepare("UPDATE projects SET visibility = 'published', published_at = NOW(), publish_requested_at = NULL WHERE id = ?")->execute([(int)$p['id']]);
            if ($ownerEmail !== '' && (int)$p['owner_id'] !== $uid) {
                send_mail($ownerEmail, 'Published: ' . $p['title'], "\"{$p['title']}\" is now public:\n\n" . app_url() . '/?project=' . (int)$p['id'] . "\n\nYou can unpublish it any time in Settings → This project.\n");
            }
        } elseif ($decision === 'reject' || $decision === 'takedown') {
            $pdo->prepare("UPDATE projects SET visibility = 'private', publish_requested_at = NULL, published_at = NULL WHERE id = ?")->execute([(int)$p['id']]);
            $why = mb_substr(trim((string)($_POST['reason'] ?? '')), 0, 500);
            if ($ownerEmail !== '' && (int)$p['owner_id'] !== $uid) {
                send_mail($ownerEmail, ($decision === 'reject' ? 'Not published: ' : 'Unpublished: ') . $p['title'],
                    "\"{$p['title']}\" " . ($decision === 'reject' ? 'wasn\'t published' : 'was taken down') . ' and is private again.'
                    . ($why !== '' ? "\n\nReason: $why" : '') . "\n");
            }
        } else {
            fail('Unknown decision');
        }
        json_out(['ok' => true, 'requests' => publish_requests()]);
    }

    case 'set_featured': {
        // the project the album site (jambi.co.uk) shows
        admin_only($isAdmin);
        $p = require_project($user);
        set_setting('featured_project', (string)$p['id']);
        json_out(['storage' => storage_info($user), 'ok' => true, 'projects' => projects_list($uid)]);
    }

    case 'save_settings': {
        $p = require_project($user);
        $d = (int)($_POST['eq_detail'] ?? $p['eq_detail']);
        $pdo->prepare('UPDATE projects SET artist = ?, title = ?, kind = ?, allow_downloads = ?, release_mode = ?, eq_detail = ? WHERE id = ?')
            ->execute([
                mb_substr(trim(preg_replace('/\s+/u', ' ', (string)($_POST['artist'] ?? '')) ?? ''), 0, 100),
                clean_title($_POST['album_title'] ?? '', 150),
                ($_POST['kind'] ?? $p['kind']) === 'ep' ? 'ep' : 'lp',
                ($_POST['allow_downloads'] ?? '0') === '1' ? 1 : 0,
                ($_POST['release_mode'] ?? '0') === '1' ? 1 : 0,
                in_array($d, [3, 6, 12, 24], true) ? $d : 3,
                (int)$p['id'],
            ]);
        json_out(['storage' => storage_info($user), 'ok' => true, 'settings' => project_settings(project_by_id((int)$p['id'])), 'projects' => projects_list($uid)]);
    }

    case 'upload_cover': {
        $p = require_project($user);
        [$file, $ext] = validated_image('file');
        if (!is_dir(COVER_DIR) && !mkdir(COVER_DIR, 0755, true)) {
            throw new RuntimeException('Cannot create cover dir');
        }
        $name = 'cover-' . bin2hex(random_bytes(6)) . '.' . $ext;
        if (!move_uploaded_file($file['tmp_name'], COVER_DIR . '/' . $name)) {
            throw new RuntimeException('move_uploaded_file failed for cover');
        }
        @chmod(COVER_DIR . '/' . $name, 0644);
        $pdo->prepare('UPDATE projects SET cover = ? WHERE id = ?')->execute([$name, (int)$p['id']]);
        safe_unlink(COVER_DIR, $p['cover']);
        json_out(['storage' => storage_info($user), 'ok' => true, 'settings' => project_settings(project_by_id((int)$p['id']))]);
    }

    case 'remove_cover': {
        $p = require_project($user);
        $pdo->prepare("UPDATE projects SET cover = '' WHERE id = ?")->execute([(int)$p['id']]);
        safe_unlink(COVER_DIR, $p['cover']);
        json_out(['storage' => storage_info($user), 'ok' => true, 'settings' => project_settings(project_by_id((int)$p['id']))]);
    }

    // --------------------------------------------------------------- tracks

    case 'add_track': {
        $p = require_project($user);
        $title = clean_title($_POST['title'] ?? '');
        if (project_device($p, $user)) {
            $file = device_file(['mp3', 'flac'], (int)config('max_track_mb', 400));
            $name = '';
        } else {
            $file = incoming_audio($user, 'file', ['mp3', 'flac'], (int)config('max_track_mb', 400));
            check_quota($user, (int)$file['size']);
            $name = store_audio($file, $uid, 'track');
        }
        $stmt = $pdo->prepare('SELECT COALESCE(MAX(position), 0) + 1 FROM tracks WHERE project_id = ?');
        $stmt->execute([(int)$p['id']]);
        $pos = (int)$stmt->fetchColumn();
        $pdo->prepare('INSERT INTO tracks (project_id, position, title, filename, original_name, file_size, duration_sec, waveform) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([(int)$p['id'], $pos, $title, $name, mb_substr((string)$file['name'], 0, 255), (int)$file['size'],
                       clean_duration($_POST['duration'] ?? null), clean_waveform($_POST['waveform'] ?? null)]);
        $trackId = (int)$pdo->lastInsertId();
        set_bounce($trackId, $_POST['bounce'] ?? null);
        json_out(['storage' => storage_info($user), 'ok' => true, 'track_id' => $trackId, 'tracks' => $tracksOf($p)]);
    }

    case 'replace_file': {
        // Overwrite: the new file fully replaces the old one, which is deleted.
        $track = find_track((int)($_POST['id'] ?? 0), $uid);
        if (project_device(project_by_id((int)$track['project_id']), $user)) {
            $file = device_file(['mp3', 'flac'], (int)config('max_track_mb', 400));
            $name = '';
        } else {
            $file = incoming_audio($user, 'file', ['mp3', 'flac'], (int)config('max_track_mb', 400));
            check_quota($user, (int)$file['size'], (int)$track['file_size']);
            $name = store_audio($file, $uid, 'track');
        }
        $oldPath = $track['filename'] !== '' ? track_path($track, $uid) : '';
        $pdo->prepare('UPDATE tracks SET filename = ?, original_name = ?, file_size = ?, duration_sec = ?, waveform = ?, version = version + 1 WHERE id = ?')
            ->execute([$name, mb_substr((string)$file['name'], 0, 255), (int)$file['size'], clean_duration($_POST['duration'] ?? null),
                       clean_waveform($_POST['waveform'] ?? null), (int)$track['id']]); // new audio: the old waveform no longer matches
        set_bounce((int)$track['id'], $_POST['bounce'] ?? null);
        if ($oldPath !== '') {
            unlink_path($oldPath);
        }
        prune_analyses((int)$track['id']);
        json_out(['storage' => storage_info($user), 'ok' => true, 'tracks' => $tracksOf(project_by_id((int)$track['project_id']))]);
    }

    // ------------------------------------------- moving a project between this browser and the cloud
    // To the cloud: the browser uploads each track's audio (cloud_track, no new bounce), then
    // set_storage to=cloud. To this computer: the browser downloads every track first, then
    // set_storage to=device deletes the server copies.

    case 'cloud_track': {
        if ($device) {
            fail('Cloud storage isn\'t on for your account', 403);
        }
        $track = find_track((int)($_POST['id'] ?? 0), $uid);
        if ($track['filename'] === '') {
            $file = incoming_audio($user, 'file', ['mp3', 'flac'], (int)config('max_track_mb', 400));
            check_quota($user, (int)$file['size']);
            $name = store_audio($file, $uid, 'track');
            $pdo->prepare('UPDATE tracks SET filename = ?, file_size = ? WHERE id = ?')->execute([$name, (int)$file['size'], (int)$track['id']]);
        }
        json_out(['storage' => storage_info($user), 'ok' => true, 'tracks' => $tracksOf(project_by_id((int)$track['project_id']))]);
    }

    case 'set_storage': {
        $p = require_project($user);
        $to = ($_POST['to'] ?? '') === 'cloud' ? 'cloud' : 'device';
        $stmt = $pdo->prepare('SELECT * FROM tracks WHERE project_id = ?');
        $stmt->execute([(int)$p['id']]);
        $tracks = $stmt->fetchAll();
        if ($to === 'cloud') {
            if ($device) {
                fail('Cloud storage isn\'t on for your account', 403);
            }
            $left = count(array_filter($tracks, fn($t) => $t['filename'] === ''));
            if ($left) {
                fail($left . ' track' . ($left === 1 ? '' : 's') . ' still need uploading', 409);
            }
        } else {
            foreach ($tracks as $t) {
                if ($t['filename'] !== '') {
                    unlink_path(track_path($t, $uid));
                }
            }
            $pdo->prepare("UPDATE tracks SET filename = '' WHERE project_id = ?")->execute([(int)$p['id']]);
        }
        $pdo->prepare('UPDATE projects SET storage = ? WHERE id = ?')->execute([$to, (int)$p['id']]);
        $p = project_by_id((int)$p['id']);
        json_out(['storage' => storage_info($user), 'ok' => true, 'settings' => project_settings($p),
                  'projects' => projects_list($uid), 'tracks' => $tracksOf($p)]);
    }

    case 'set_bounce': {
        $track = find_track((int)($_POST['id'] ?? 0), $uid);
        set_bounce((int)$track['id'], $_POST['bounce'] ?? null);
        json_out(['storage' => storage_info($user), 'ok' => true, 'tracks' => $tracksOf(project_by_id((int)$track['project_id']))]);
    }

    case 'rename_track': {
        $track = find_track((int)($_POST['id'] ?? 0), $uid);
        $pdo->prepare('UPDATE tracks SET title = ? WHERE id = ?')->execute([clean_title($_POST['title'] ?? ''), (int)$track['id']]);
        json_out(['storage' => storage_info($user), 'ok' => true, 'tracks' => $tracksOf(project_by_id((int)$track['project_id']))]);
    }

    case 'delete_track': {
        $track = find_track((int)($_POST['id'] ?? 0), $uid);
        $pdo->prepare('DELETE FROM tracks WHERE id = ?')->execute([(int)$track['id']]);
        $pdo->prepare('DELETE FROM analyses WHERE track_id = ?')->execute([(int)$track['id']]);
        unlink_path(track_path($track, $uid));
        renumber_positions((int)$track['project_id']);
        json_out(['storage' => storage_info($user), 'ok' => true, 'tracks' => $tracksOf(project_by_id((int)$track['project_id']))]);
    }

    case 'reorder': {
        $p = require_project($user);
        $ids = json_decode((string)($_POST['ids'] ?? '[]'), true);
        if (!is_array($ids)) {
            fail('Bad order');
        }
        $ids = array_values(array_unique(array_map('intval', $ids)));
        $stmt = $pdo->prepare('SELECT id FROM tracks WHERE project_id = ?');
        $stmt->execute([(int)$p['id']]);
        $existing = array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN));
        sort($existing);
        $check = $ids;
        sort($check);
        if ($check !== $existing) {
            fail('Track list changed, reload the page', 409);
        }
        $pdo->beginTransaction();
        $stmt = $pdo->prepare('UPDATE tracks SET position = ? WHERE id = ? AND project_id = ?');
        foreach ($ids as $i => $id) {
            $stmt->execute([$i + 1, $id, (int)$p['id']]);
        }
        $pdo->commit();
        json_out(['storage' => storage_info($user), 'ok' => true, 'tracks' => $tracksOf($p)]);
    }

    case 'save_analysis': {
        $track = find_track((int)($_POST['id'] ?? 0), $uid);
        $version = (int)($_POST['version'] ?? 0);
        $summary = (string)($_POST['summary'] ?? '');
        if ($version < 1 || $version > (int)$track['version']) {
            fail('Bad version');
        }
        if (strlen($summary) > 200000 || !is_array(json_decode($summary, true))) {
            fail('Bad analysis data');
        }
        $pdo->prepare('INSERT INTO analyses (track_id, version, summary) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE summary = VALUES(summary), created_at = CURRENT_TIMESTAMP')
            ->execute([(int)$track['id'], $version, $summary]);
        prune_analyses((int)$track['id']);
        json_out(['storage' => storage_info($user), 'ok' => true]);
    }

    case 'save_waveform': {
        $track = find_track((int)($_POST['id'] ?? 0), $uid);
        if ((int)($_POST['version'] ?? 0) !== (int)$track['version']) {
            fail('Track changed, waveform skipped', 409);
        }
        $wf = clean_waveform($_POST['waveform'] ?? null);
        if ($wf === null) {
            fail('Bad waveform data');
        }
        $pdo->prepare('UPDATE tracks SET waveform = ? WHERE id = ?')->execute([$wf, (int)$track['id']]);
        json_out(['storage' => storage_info($user), 'ok' => true, 'tracks' => $tracksOf(project_by_id((int)$track['project_id']))]);
    }

    case 'save_lyrics': {
        $track = find_track((int)($_POST['id'] ?? 0), $uid);
        $lyrics = trim(str_replace(["\r\n", "\r"], "\n", (string)($_POST['lyrics'] ?? '')));
        if (mb_strlen($lyrics) > 20000) {
            fail('Lyrics are too long');
        }
        $pdo->prepare('UPDATE tracks SET lyrics = ? WHERE id = ?')->execute([$lyrics === '' ? null : $lyrics, (int)$track['id']]);
        json_out(['storage' => storage_info($user), 'ok' => true, 'tracks' => $tracksOf(project_by_id((int)$track['project_id']))]);
    }

    // ----------------------------------------------------------- references

    case 'add_ref': {
        $title = clean_title($_POST['title'] ?? '');
        if ($device) {
            $file = device_file(['mp3', 'flac'], (int)config('max_ref_mb', 400));
            $name = '';
        } else {
            $file = incoming_audio($user, 'file', ['mp3', 'flac'], (int)config('max_ref_mb', 400));
            check_quota($user, (int)$file['size']);
            $name = store_audio($file, $uid, 'ref');
        }
        $pdo->prepare('INSERT INTO reference_tracks (owner_id, title, filename, original_name, file_size) VALUES (?, ?, ?, ?, ?)')
            ->execute([$uid, $title, $name, mb_substr((string)$file['name'], 0, 255), (int)$file['size']]);
        json_out(['storage' => storage_info($user), 'ok' => true, 'ref_id' => (int)$pdo->lastInsertId(), 'refs' => list_refs($uid)]);
    }

    case 'delete_ref': {
        $stmt = $pdo->prepare('SELECT * FROM reference_tracks WHERE id = ? AND owner_id = ?');
        $stmt->execute([(int)($_POST['id'] ?? 0), $uid]);
        $ref = $stmt->fetch();
        if (!$ref) {
            fail('Reference not found', 404);
        }
        $pdo->prepare('DELETE FROM reference_tracks WHERE id = ?')->execute([(int)$ref['id']]);
        unlink_path(ref_path($ref));
        json_out(['storage' => storage_info($user), 'ok' => true, 'refs' => list_refs($uid)]);
    }

    // ------------------------------------------------- plugin link (per account)

    case 'plugin_token': {
        // new link token for this account's plugin; replaces (and so revokes) the previous one
        $token = bin2hex(random_bytes(24));
        $pdo->prepare('UPDATE users SET plugin_token_hash = ?, plugin_token_created = NOW() WHERE id = ?')->execute([hash('sha256', $token), $uid]);
        json_out(['storage' => storage_info($user), 'ok' => true, 'token' => $token] + plugin_info($user));
    }

    case 'plugin_unlink': {
        $pdo->prepare('UPDATE users SET plugin_token_hash = NULL, plugin_token_created = NULL WHERE id = ?')->execute([$uid]);
        json_out(['storage' => storage_info($user), 'ok' => true] + plugin_info($user));
    }

    default:
        fail('Unknown action');
}
