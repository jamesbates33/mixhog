<?php
// One-time admin account setup. Works only while no admin account exists.
// If the old admin passcode is set, it must be entered: that proves you own the site.
require __DIR__ . '/_bootstrap.php';
require __DIR__ . '/_page.php';

$hasAdmin = (int)db()->query("SELECT COUNT(*) FROM users WHERE role = 'admin'")->fetchColumn() > 0;
if ($hasAdmin) {
    page_message('Setup complete', 'The admin account already exists. This page is disabled.');
}

$passcode = passcode_hash();
$error = '';
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
    rate_limit('setup', 5, 15);
    $email = strtolower(trim((string)($_POST['email'] ?? '')));
    $a = (string)($_POST['password'] ?? '');
    $b = (string)($_POST['confirm'] ?? '');
    if ($passcode !== '' && !password_verify((string)($_POST['passcode'] ?? ''), $passcode)) {
        note_attempt('setup');
        $error = 'Wrong passcode.';
    } elseif ($email === '' || strlen($email) > 254 || filter_var($email, FILTER_VALIDATE_EMAIL) === false) {
        $error = 'Enter a valid email address.';
    } elseif (mb_strlen($a) < PASSWORD_MIN) {
        $error = 'Password must be at least ' . PASSWORD_MIN . ' characters.';
    } elseif (strlen($a) > 72) {
        $error = 'Password is too long (72 bytes max).';
    } elseif (!hash_equals($a, $b)) {
        $error = 'The two passwords don\'t match.';
    } else {
        db()->prepare("INSERT INTO users (email, password_hash, role, email_confirmed_at, storage_limit) VALUES (?, ?, 'admin', NOW(), NULL)")
            ->execute([$email, password_hash($a, PASSWORD_DEFAULT)]);
        $admin = user_by_email($email);
        // a fresh install has no projects yet (an upgraded one got Bedrock from migration 005)
        if ((int)db()->query('SELECT COUNT(*) FROM projects')->fetchColumn() === 0) {
            db()->prepare("INSERT INTO projects (owner_id, title, artist) VALUES (?, 'My first project', '')")->execute([(int)$admin['id']]);
            $pid = (int)db()->lastInsertId();
            set_setting('featured_project', (string)$pid);
            db()->prepare('UPDATE users SET last_project_id = ? WHERE id = ?')->execute([$pid, (int)$admin['id']]);
        }
        login_session(user_by_email($email));
        page_message('Admin account created', 'You are logged in. From now on, log in with this email and password. The old passcode no longer works.');
    }
}

page_start('Create the admin account');
$min = PASSWORD_MIN;
$err = $error !== '' ? '<p class="err">' . htmlspecialchars($error) . '</p>' : '';
$pc = $passcode !== ''
    ? '<label>Current admin passcode<input type="password" name="passcode" autocomplete="off" required></label>'
    : '';
echo <<<HTML
<form method="post"><h2>Create the admin account</h2>$err
  <p>This replaces the passcode with an email and password. You'll get full admin access; beta testers sign up with codes you create in Settings.</p>
  $pc
  <label>Email<input type="email" name="email" autocomplete="email" required></label>
  <label>Password (at least $min characters)<input type="password" name="password" autocomplete="new-password" minlength="$min" required></label>
  <label>Confirm password<input type="password" name="confirm" autocomplete="new-password" minlength="$min" required></label>
  <button>Create admin account</button>
</form>
HTML;
page_end();
