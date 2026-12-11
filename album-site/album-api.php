<?php
/*
 * The album site's admin API (admin.php / album-assets/admin.js). POST action=…
 *
 *   setup     code, password, confirm     first run only: the code is in the data folder's SETUP-CODE.txt
 *   login     password
 *   logout
 *   password  current, password, confirm  (logs out every other session)
 *   status                                everything the admin page shows
 *   link      key                         connect to MixHog with an album key (checked straight away)
 *   unlink
 *   settings  note, show_bounce, downloads, gapless, tracks (JSON {id: {hidden, download}})
 *   sync_start                            fetch MixHog's manifest; returns the files that need copying
 *   sync_file kind=track|cover, id        copy one file (one request each, so no time limit is hit)
 *   sync_finish                           switch the album over, delete files nothing uses any more
 */
require __DIR__ . '/album-lib.php';

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    fail('Method not allowed', 405);
}
$action = (string)($_POST['action'] ?? '');
$adm = admin_info();

// ---------------------------------------------------------------- not logged in
if ($action === 'setup') {
    if ($adm['hash'] !== '') {
        fail('The admin password is already set.');
    }
    check_attempts();
    if (!hash_equals(setup_code(), strtoupper(trim((string)($_POST['code'] ?? ''))))) {
        note_attempt();
        fail('That setup code is wrong. It\'s in SETUP-CODE.txt in the data folder (see cPanel File Manager).', 403);
    }
    $pw = new_password();
    jwrite('admin', ['hash' => password_hash($pw, PASSWORD_DEFAULT), 'epoch' => 1]);
    @unlink(data_dir() . '/SETUP-CODE.txt');
    log_in(1);
    json_out(['ok' => true, 'csrf' => csrf_token()]);
}
if ($action === 'login') {
    if ($adm['hash'] === '') {
        fail('Set the admin password first.');
    }
    check_attempts();
    usleep(random_int(200000, 400000));
    $pw = (string)($_POST['password'] ?? '');
    if ($pw === '' || strlen($pw) > 72 || !password_verify($pw, $adm['hash'])) {
        note_attempt();
        fail('Wrong password', 401);
    }
    log_in((int)$adm['epoch']);
    json_out(['ok' => true, 'csrf' => csrf_token()]);
}

// ---------------------------------------------------------------- logged in
require_admin();

switch ($action) {
    case 'logout':
        $_SESSION = [];
        session_destroy();
        json_out(['ok' => true]);

    case 'password':
        $cur = (string)($_POST['current'] ?? '');
        if (!password_verify($cur, $adm['hash'])) {
            fail('Your current password is wrong', 403);
        }
        $pw = new_password();
        $epoch = (int)$adm['epoch'] + 1;
        jwrite('admin', ['hash' => password_hash($pw, PASSWORD_DEFAULT), 'epoch' => $epoch]);
        log_in($epoch);
        json_out(['ok' => true, 'csrf' => csrf_token()]);

    case 'status':
        json_out(status());

    case 'link':
        $link = parse_album_key((string)($_POST['key'] ?? ''));
        if (!$link) {
            fail('That doesn\'t look like an album key. Make one on MixHog: Settings → This project → Make album key.');
        }
        $m = fetch_manifest($link);   // fails with MixHog's message if the key is wrong
        jwrite('link', $link + ['linked_at' => date('c')]);
        json_out(['ok' => true, 'project' => $m['project']['title']] + status());

    case 'unlink':
        jdelete('link');
        json_out(status());

    case 'settings':
        $s = settings();
        $note = trim(preg_replace('/\s+/u', ' ', (string)($_POST['note'] ?? '')) ?? '');
        if (mb_strlen($note) > 200) {
            fail('Keep the note to 200 characters');
        }
        $tracks = [];
        foreach ((array)json_decode((string)($_POST['tracks'] ?? '{}'), true) as $id => $t) {
            if (!ctype_digit((string)$id) || !is_array($t)) {
                continue;
            }
            $dl = in_array($t['download'] ?? '', ['on', 'off'], true) ? $t['download'] : 'default';
            if (!empty($t['hidden']) || $dl !== 'default') {
                $tracks[(string)$id] = ['hidden' => !empty($t['hidden']), 'download' => $dl];
            }
        }
        jwrite('settings', [
            'note'        => $note,
            'show_bounce' => ($_POST['show_bounce'] ?? '0') === '1',
            'downloads'   => ($_POST['downloads'] ?? '0') === '1',
            'gapless'     => ($_POST['gapless'] ?? '0') === '1',
            'tracks'      => $tracks,
        ] + $s);
        json_out(status());

    case 'sync_start':
        $link = need_link();
        $m = fetch_manifest($link);
        $need = [];
        $missing = [];
        foreach ($m['tracks'] as &$t) {
            if (empty($t['available']) || !isset(AUDIO_TYPES[$t['format'] ?? ''])) {
                $t['file'] = null;
                $missing[] = $t['title'];
                continue;
            }
            $t['file'] = 't' . (int)$t['id'] . '-v' . (int)$t['version'] . '.' . $t['format'];
            if (!have_file($t['file'], (int)$t['size'])) {
                $need[] = ['kind' => 'track', 'id' => (int)$t['id'], 'title' => $t['title'], 'size' => (int)$t['size']];
            }
        }
        unset($t);
        $cover = $m['project']['cover'];
        if ($cover && isset(IMAGE_TYPES[$cover['format']])) {
            $m['project']['cover']['file'] = 'cover-' . substr(sha1($cover['name'] . ':' . $cover['size']), 0, 16) . '.' . $cover['format'];
            if (!have_file($m['project']['cover']['file'], (int)$cover['size'])) {
                $need[] = ['kind' => 'cover', 'id' => 0, 'title' => 'Cover', 'size' => (int)$cover['size']];
            }
        } else {
            $m['project']['cover'] = null;
        }
        jwrite('pending', $m + ['started' => time()]);
        json_out(['ok' => true, 'project' => $m['project']['title'], 'need' => $need, 'missing' => $missing,
                  'storage' => $m['project']['storage'] ?? 'cloud', 'tracks' => count($m['tracks'])]);

    case 'sync_file':
        $link = need_link();
        $p = jread('pending', null) ?? fail('Start the sync again');
        $kind = (string)($_POST['kind'] ?? '');
        $id = (int)($_POST['id'] ?? 0);
        if ($kind === 'cover') {
            $item = $p['project']['cover'] ?? null;
            $query = 'cover=1';
        } else {
            $item = null;
            foreach ($p['tracks'] as $t) {
                if ((int)$t['id'] === $id && !empty($t['file'])) {
                    $item = $t;
                }
            }
            $query = 'track=' . $id;
        }
        if (!$item || empty($item['file'])) {
            fail('That file isn\'t part of this sync');
        }
        @set_time_limit(900);
        ignore_user_abort(true);
        $dest = file_path($item['file']);
        $part = data_dir() . '/files/.part-' . bin2hex(random_bytes(6));
        [$status, , $err] = mixhog_get($link, $query, $part);
        $got = is_file($part) ? filesize($part) : 0;
        if ($status !== 200 || $got !== (int)$item['size']) {
            @unlink($part);
            fail('Copying ' . ($kind === 'cover' ? 'the cover' : '"' . $item['title'] . '"') . ' failed (' . ($err !== '' ? $err : 'HTTP ' . $status . ', ' . $got . ' of ' . (int)$item['size'] . ' bytes') . '). Try Sync again.', 502);
        }
        rename($part, $dest);
        json_out(['ok' => true]);

    case 'sync_finish':
        $p = jread('pending', null) ?? fail('Start the sync again');
        $old = album();
        $tracks = [];
        foreach ($p['tracks'] as $t) {
            if (!empty($t['file']) && !have_file($t['file'], (int)$t['size'])) {
                fail('"' . $t['title'] . '" didn\'t copy. Try Sync again.');
            }
            $tracks[] = [
                'id' => (int)$t['id'], 'position' => (int)$t['position'], 'title' => (string)$t['title'],
                'bounce' => $t['bounce'], 'duration' => $t['duration'], 'version' => (int)$t['version'],
                'format' => $t['format'], 'size' => (int)$t['size'], 'waveform' => $t['waveform'], 'file' => $t['file'],
            ];
        }
        $album = [
            'title'  => (string)$p['project']['title'],
            'artist' => (string)$p['project']['artist'],
            'kind'   => (string)$p['project']['kind'],
            'cover'  => $p['project']['cover'] ? ['file' => $p['project']['cover']['file']] : null,
            'tracks' => $tracks,
            'source' => ['site' => need_link()['site'], 'project_id' => (int)$p['project']['id']],
            'synced_at' => date('c'),
        ];
        jwrite('album', $album);
        jdelete('pending');

        // what changed, for the admin page
        $before = [];
        foreach (($old['tracks'] ?? []) as $t) {
            $before[(int)$t['id']] = $t;
        }
        $added = $updated = [];
        foreach ($tracks as $t) {
            $b = $before[$t['id']] ?? null;
            if (!$b) {
                $added[] = $t['title'];
            } elseif ($b['version'] !== $t['version'] || $b['title'] !== $t['title'] || $b['position'] !== $t['position'] || $b['bounce'] !== $t['bounce']) {
                $updated[] = $t['title'];
            }
            unset($before[$t['id']]);
        }
        $removed = array_values(array_map(fn($t) => $t['title'], $before));

        // delete files nothing uses any more (old bounces, old covers, broken copies)
        $keep = array_filter(array_merge(array_column($tracks, 'file'), [$album['cover']['file'] ?? null]));
        foreach (scandir(data_dir() . '/files') ?: [] as $f) {
            if (is_file(data_dir() . '/files/' . $f) && !in_array($f, $keep, true)) {
                @unlink(data_dir() . '/files/' . $f);
            }
        }
        // per-track settings for tracks that are gone
        $s = settings();
        $s['tracks'] = array_intersect_key($s['tracks'], array_flip(array_map('strval', array_column($tracks, 'id'))));
        jwrite('settings', $s);
        json_out(['ok' => true, 'added' => $added, 'updated' => $updated, 'removed' => $removed] + status());

    default:
        fail('Unknown action');
}

// ---------------------------------------------------------------- helpers

function new_password(): string
{
    $pw = (string)($_POST['password'] ?? '');
    if (mb_strlen($pw) < PASSWORD_MIN) {
        fail('Use at least ' . PASSWORD_MIN . ' characters');
    }
    if (strlen($pw) > 72) {
        fail('That password is too long (72 bytes max)');
    }
    if (!hash_equals($pw, (string)($_POST['confirm'] ?? ''))) {
        fail('The two passwords don\'t match');
    }
    return $pw;
}

function log_in(int $epoch): void
{
    start_session();
    session_regenerate_id(true);
    $_SESSION['album_admin'] = true;
    $_SESSION['album_epoch'] = $epoch;
    unset($_SESSION['album_csrf']);
}

function need_link(): array
{
    $l = jread('link', null);
    if (!$l || empty($l['token'])) {
        fail('Connect to MixHog first: paste an album key.');
    }
    return $l;
}

function have_file(string $name, int $size): bool
{
    $f = file_path($name);
    return is_file($f) && filesize($f) === $size;
}

function status(): array
{
    $a = album();
    $s = settings();
    $l = jread('link', null);
    $tracks = [];
    foreach (($a['tracks'] ?? []) as $t) {
        $tracks[] = [
            'id' => (int)$t['id'], 'title' => $t['title'], 'bounce' => $t['bounce'], 'duration' => $t['duration'],
            'format' => $t['format'], 'size' => $t['size'], 'available' => !empty($t['file']),
        ] + track_settings($s, (int)$t['id']);
    }
    return [
        'ok'       => true,
        'linked'   => $l ? ['site' => $l['site'], 'since' => $l['linked_at'] ?? null] : null,
        'album'    => $a ? ['title' => $a['title'], 'artist' => $a['artist'], 'kind' => $a['kind'], 'synced_at' => $a['synced_at'],
                            'cover' => !empty($a['cover']['file']) ? 'play.php?cover=1&v=' . rawurlencode($a['cover']['file']) : null] : null,
        'settings' => ['note' => $s['note'], 'show_bounce' => $s['show_bounce'], 'downloads' => $s['downloads'], 'gapless' => $s['gapless']],
        'tracks'   => $tracks,
    ];
}
