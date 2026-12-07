<?php
// The logged-in user's own account.
//   GET                                       -> { user }
//   GET  ?action=export                       -> everything stored about you, as a JSON download
//   POST action=password current, password    -> changes the password (logs out other sessions)
//   POST action=name     name                 -> sets the username (shown instead of the email, can log in; '' clears it)
//   POST action=delete   password, confirm=DELETE -> deletes the account and everything in it
require __DIR__ . '/_bootstrap.php';

$user = require_login();
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'GET') {
    if (($_GET['action'] ?? '') === 'export') {
        export_account($user);
    }
    json_out(['user' => user_public($user)]);
}

/** UK GDPR right of access: every row about this account (audio files download from the projects). */
function export_account(array $user): void
{
    $pdo = db();
    $uid = (int)$user['id'];
    $q = function (string $sql, array $args) use ($pdo): array {
        $stmt = $pdo->prepare($sql);
        $stmt->execute($args);
        return $stmt->fetchAll();
    };
    $projects = $q('SELECT id, title, artist, kind, visibility, allow_downloads, release_mode, eq_detail, cover, created_at, updated_at, publish_requested_at, published_at FROM projects WHERE owner_id = ?', [$uid]);
    foreach ($projects as &$p) {
        $p['tracks'] = $q('SELECT id, position, title, original_name, file_size, duration_sec, version, bounce, lyrics, created_at, updated_at FROM tracks WHERE project_id = ? ORDER BY position', [(int)$p['id']]);
        foreach ($p['tracks'] as &$t) {
            $t['saved_analyses'] = array_map(fn($a) => ['version' => (int)$a['version'], 'created_at' => $a['created_at'], 'summary' => json_decode($a['summary'], true)],
                $q('SELECT version, summary, created_at FROM analyses WHERE track_id = ? ORDER BY version', [(int)$t['id']]));
        }
        unset($t);
    }
    unset($p);
    $data = [
        'exported_at' => date('c'),
        'account'     => [
            'email' => $user['email'], 'username' => $user['display_name'] ?? null, 'role' => $user['role'], 'created_at' => $user['created_at'],
            'email_confirmed_at' => $user['email_confirmed_at'], 'terms_accepted_at' => $user['terms_accepted_at'] ?? null,
            'last_login_at' => $user['last_login_at'], 'storage_limit_bytes' => $user['storage_limit'] !== null ? (int)$user['storage_limit'] : null,
            'disabled' => (bool)$user['disabled'], 'plugin_linked_at' => $user['plugin_token_created'] ?? null,
            'note' => 'Your password and plugin link are stored only as one-way hashes, so they are not included.',
        ],
        'storage_used_bytes' => storage_used($uid),
        'projects'    => $projects,
        'references'  => $q('SELECT id, title, original_name, file_size, created_at FROM reference_tracks WHERE owner_id = ?', [$uid]),
        'login_attempts_last_24h' => $q('SELECT kind, ip, attempted_at FROM login_attempts WHERE email = ?', [$user['email']]),
    ];
    header('Content-Type: application/json; charset=utf-8');
    header('Content-Disposition: attachment; filename="mixhog-account-' . date('Y-m-d') . '.json"');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}
require_method('POST');

switch ((string)($_POST['action'] ?? '')) {
    case 'name':
        $name = clean_username($_POST['name'] ?? '', (int)$user['id']);
        try {
            db()->prepare('UPDATE users SET display_name = ? WHERE id = ?')->execute([$name === '' ? null : $name, $user['id']]);
        } catch (PDOException $e) {
            if (strpos($e->getMessage(), 'uq_display_name') === false) {
                throw $e;
            }
            fail('That username is taken'); // someone else picked it at the same moment
        }
        $user['display_name'] = $name === '' ? null : $name;
        json_out(['ok' => true, 'user' => user_public($user)]);

    case 'password':
        rate_limit('password', 5, 15);
        $current = (string)($_POST['current'] ?? '');
        if ($current === '' || strlen($current) > 72 || !password_verify($current, $user['password_hash'])) {
            note_attempt('password', $user['email']);
            fail('Your current password is wrong', 403);
        }
        $new = check_new_password($_POST['password'] ?? '');
        if (!hash_equals($new, (string)($_POST['confirm_new'] ?? ''))) {
            fail('The two new passwords don\'t match');
        }
        $pdo = db();
        $pdo->prepare('UPDATE users SET password_hash = ?, session_epoch = session_epoch + 1 WHERE id = ?')
            ->execute([password_hash($new, PASSWORD_DEFAULT), $user['id']]);
        $pdo->prepare("DELETE FROM email_tokens WHERE user_id = ? AND purpose = 'reset'")->execute([$user['id']]);
        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
        $stmt->execute([$user['id']]);
        login_session($stmt->fetch()); // this browser stays logged in
        unset($_SESSION['csrf']);
        json_out(['ok' => true, 'csrf' => csrf_token()]);

    case 'delete':
        rate_limit('password', 5, 15);
        if ($user['role'] === 'admin') {
            fail('The admin account can\'t delete itself here', 403);
        }
        $pw = (string)($_POST['password'] ?? '');
        if ($pw === '' || strlen($pw) > 72 || !password_verify($pw, $user['password_hash'])) {
            note_attempt('password', $user['email']);
            fail('Your password is wrong', 403);
        }
        if (trim((string)($_POST['confirm'] ?? '')) !== 'DELETE') {
            fail('Type DELETE to confirm');
        }
        delete_account((int)$user['id']);
        end_session();
        json_out(['ok' => true]);

    default:
        fail('Unknown action');
}
