<?php
// Admin panel: accounts and server storage (admin only).
//   GET                                          -> { users, server }
//   POST action=set_plan     id, plan (free | beta)  -- beta = cloud storage, given by the admin
//   POST action=set_limit    id, limit_mb ('' = unlimited)
//   POST action=set_disabled id, disabled (0|1)
//   POST action=delete       id, confirm (their email)
require __DIR__ . '/_bootstrap.php';

require_admin();
$me = current_user();
$pdo = db();

function users_list(): array
{
    $rows = db()->query("SELECT u.id, u.email, u.display_name, u.role, u.plan, u.disabled, u.email_confirmed_at, u.created_at, u.last_login_at,
                                u.storage_limit, u.plugin_token_hash IS NOT NULL AS plugin, b.code, b.note,
                                (SELECT COUNT(*) FROM projects p WHERE p.owner_id = u.id) AS projects,
                                (SELECT COUNT(*) FROM projects p WHERE p.owner_id = u.id AND p.visibility = 'published') AS published,
                                COALESCE((SELECT SUM(t.file_size) FROM tracks t JOIN projects p ON p.id = t.project_id WHERE p.owner_id = u.id AND t.filename <> ''), 0)
                                  + COALESCE((SELECT SUM(r.file_size) FROM reference_tracks r WHERE r.owner_id = u.id AND r.filename <> ''), 0) AS used
                         FROM users u LEFT JOIN beta_codes b ON b.id = u.beta_code_id
                         ORDER BY u.role = 'admin' DESC, u.created_at")->fetchAll();
    return array_map(fn($u) => [
        'id'         => (int)$u['id'],
        'username'   => $u['display_name'],
        'email'      => $u['email'],
        'role'       => $u['role'],
        'plan'       => $u['plan'],
        'disabled'   => (bool)$u['disabled'],
        'confirmed'  => $u['email_confirmed_at'] !== null,
        'created_at' => $u['created_at'],
        'last_login' => $u['last_login_at'],
        'limit'      => $u['storage_limit'] !== null ? (int)$u['storage_limit'] : null,
        'used'       => (int)$u['used'],
        'projects'   => (int)$u['projects'],
        'published'  => (int)$u['published'],
        'plugin'     => (bool)$u['plugin'],
        'code'       => $u['code'],
        'note'       => $u['note'],
    ], $rows);
}

/** Everything stored, against the hosting budget (config server_storage_gb, default 10). */
function server_info(array $users): array
{
    $used = array_sum(array_column($users, 'used'));
    $budget = (int)config('server_storage_gb', 10) * 1024 * 1024 * 1024;
    return ['used' => $used, 'budget' => $budget, 'warn' => $used >= 0.8 * $budget];
}

function out(): void
{
    $users = users_list();
    json_out(['ok' => true, 'users' => $users, 'server' => server_info($users)]);
}

/** The account an action is about; never the admin's own (use Account / Settings for that). */
function target(array $me): array
{
    $stmt = db()->prepare('SELECT * FROM users WHERE id = ?');
    $stmt->execute([(int)($_POST['id'] ?? 0)]);
    $u = $stmt->fetch();
    if (!$u) {
        fail('User not found', 404);
    }
    if ((int)$u['id'] === (int)$me['id'] || $u['role'] === 'admin') {
        fail('Admin accounts can\'t be changed here');
    }
    return $u;
}

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'GET') {
    out();
}
require_method('POST');

switch ((string)($_POST['action'] ?? '')) {
    case 'set_plan': {
        // free: audio stays in their browser. beta: cloud storage on the server (tester_storage_mb).
        // Taking it back keeps the files they already uploaded (still playable, still counted
        // here) until they delete them; new tracks then stay in their browser.
        $u = target($me);
        $plan = (string)($_POST['plan'] ?? '');
        if (!in_array($plan, ['free', 'beta'], true)) {
            fail('Unknown plan');
        }
        $limit = $plan === 'beta' ? (int)config('tester_storage_mb', 500) * 1048576 : 0;
        $pdo->prepare('UPDATE users SET plan = ?, storage_limit = ? WHERE id = ?')->execute([$plan, $limit, (int)$u['id']]);
        out();
    }

    case 'set_limit': {
        $u = target($me);
        $mb = trim((string)($_POST['limit_mb'] ?? ''));
        if ($mb !== '' && (!ctype_digit($mb) || (int)$mb < 1 || (int)$mb > 1024 * 1024)) {
            fail('Limit must be a number of MB, or empty for unlimited');
        }
        $pdo->prepare('UPDATE users SET storage_limit = ? WHERE id = ?')->execute([$mb === '' ? null : (int)$mb * 1048576, (int)$u['id']]);
        out();
    }

    case 'set_disabled': {
        // disabled: can still log in, but may only delete their tracks / account; plugin link stops
        $u = target($me);
        $pdo->prepare('UPDATE users SET disabled = ? WHERE id = ?')->execute([($_POST['disabled'] ?? '0') === '1' ? 1 : 0, (int)$u['id']]);
        out();
    }

    case 'delete': {
        $u = target($me);
        if (strtolower(trim((string)($_POST['confirm'] ?? ''))) !== $u['email']) {
            fail('Type their email address to confirm');
        }
        delete_account((int)$u['id']);
        out();
    }

    default:
        fail('Unknown action');
}
