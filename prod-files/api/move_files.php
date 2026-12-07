<?php
// One-time (admin): moves audio from before phase 3 into private storage.
//   uploads/tracks/<file>  ->  private/files/u<owner>/<file>   (album tracks were public files)
//   private/refs/<file>    ->  private/files/u<owner>/<file>
// Safe to run again: it only moves files that are still in the old folders.
require __DIR__ . '/_bootstrap.php';
require __DIR__ . '/_page.php';

$user = current_user();
if ($user === null || $user['role'] !== 'admin') {
    page_message('Admin only', 'Log in as the admin first, then open this page again.', true);
}

$pending = function (): array {
    $rows = [];
    foreach (db()->query('SELECT t.id, t.filename, p.owner_id FROM tracks t JOIN projects p ON p.id = t.project_id') as $t) {
        if (is_file(TRACKS_DIR . '/' . basename($t['filename']))) {
            $rows[] = ['from' => TRACKS_DIR . '/' . basename($t['filename']), 'to' => user_dir((int)$t['owner_id']) . '/' . basename($t['filename'])];
        }
    }
    foreach (db()->query('SELECT id, filename, owner_id FROM reference_tracks') as $r) {
        if (is_file(REFS_DIR . '/' . basename($r['filename']))) {
            $rows[] = ['from' => REFS_DIR . '/' . basename($r['filename']), 'to' => user_dir((int)$r['owner_id']) . '/' . basename($r['filename'])];
        }
    }
    return $rows;
};

$message = '';
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
    if (!hash_equals(csrf_token(), (string)($_POST['csrf'] ?? ''))) {
        page_message('Expired', 'Reload the page and try again.', true);
    }
    $moved = 0;
    $failed = [];
    foreach ($pending() as $m) {
        $dir = dirname($m['to']);
        if (!is_dir($dir)) {
            mkdir($dir, 0750, true);
        }
        if (@rename($m['from'], $m['to'])) {
            @chmod($m['to'], 0640);
            $moved++;
        } else {
            $failed[] = basename($m['from']);
        }
    }
    $message = "Moved $moved file" . ($moved === 1 ? '' : 's') . '.' . ($failed ? ' Could not move: ' . implode(', ', $failed) : '');
}

$left = $pending();
page_start('Move files to private storage');
$csrf = htmlspecialchars(csrf_token());
$msg = $message !== '' ? '<p>' . htmlspecialchars($message) . '</p>' : '';
$count = count($left);
if ($count === 0) {
    echo '<div class="box"><h2>Private storage</h2>' . $msg . '<p>All audio is in private storage. Nothing left to move.</p><p><a href="../">Back to the site</a></p></div>';
} else {
    echo <<<HTML
<form method="post"><h2>Move files to private storage</h2>$msg
  <p>$count file(s) are still in the old folders (album tracks in the public uploads folder, references in private/refs). Moving them puts them in each account's private folder; the site streams them from there.</p>
  <input type="hidden" name="csrf" value="$csrf">
  <button>Move $count file(s)</button>
</form>
HTML;
}
page_end();
