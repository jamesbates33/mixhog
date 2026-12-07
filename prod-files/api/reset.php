<?php
// Password reset link. GET ?t=token shows the form (doesn't use the link up, so email scanners
// that open links can't spoil it); POST sets the new password and logs the user in.
require __DIR__ . '/_bootstrap.php';
require __DIR__ . '/_page.php';

$token = (string)($_POST['t'] ?? $_GET['t'] ?? '');
$row = find_email_token($token, 'reset');
if ($row === null) {
    page_message('Link expired', 'This reset link has expired or was already used. Ask for a new one from the login box.', true);
}

$error = '';
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
    $a = (string)($_POST['password'] ?? '');
    $b = (string)($_POST['confirm'] ?? '');
    if (mb_strlen($a) < PASSWORD_MIN) {
        $error = 'Password must be at least ' . PASSWORD_MIN . ' characters.';
    } elseif (strlen($a) > 72) {
        $error = 'Password is too long (72 bytes max).';
    } elseif (!hash_equals($a, $b)) {
        $error = 'The two passwords don\'t match.';
    } else {
        $pdo = db();
        $pdo->prepare('UPDATE email_tokens SET used_at = NOW() WHERE id = ?')->execute([$row['id']]);
        // a new password logs out every other session; the reset also proves the email works
        $pdo->prepare('UPDATE users SET password_hash = ?, session_epoch = session_epoch + 1,
                       email_confirmed_at = COALESCE(email_confirmed_at, NOW()) WHERE id = ?')
            ->execute([password_hash($a, PASSWORD_DEFAULT), $row['user_id']]);
        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
        $stmt->execute([$row['user_id']]);
        login_session($stmt->fetch());
        header('Location: ' . app_url() . '/?reset=1', true, 303);
        exit;
    }
}

page_start('Choose a new password');
$t = htmlspecialchars($token);
$min = PASSWORD_MIN;
$err = $error !== '' ? '<p class="err">' . htmlspecialchars($error) . '</p>' : '';
echo <<<HTML
<form method="post" action="reset.php"><h2>Choose a new password</h2>$err
  <input type="hidden" name="t" value="$t">
  <label>New password (at least $min characters)<input type="password" name="password" autocomplete="new-password" minlength="$min" required autofocus></label>
  <label>Confirm<input type="password" name="confirm" autocomplete="new-password" minlength="$min" required></label>
  <button>Save password</button>
</form>
HTML;
page_end();
