<?php
// POST email (an email or a username), password  ->  starts a session.
require __DIR__ . '/_bootstrap.php';
require_method('POST');
require_turnstile();

$login = trim((string)($_POST['email'] ?? ''));
$password = (string)($_POST['password'] ?? '');
$user = user_by_login($login);
// attempts count against the account whichever way it was named (email or username)
$email = $user ? $user['email'] : mb_strtolower(mb_substr($login, 0, 254));

// Per IP and per account. No site-wide lockout: with many accounts that would let anyone
// lock everybody out.
rate_limit('login', (int)config('max_attempts_per_ip', 5), 15, $email, 10);
usleep(random_int(200000, 400000)); // slow down guessing

// Verify against a dummy hash when there's no such account, so timing doesn't reveal it.
$hash = $user['password_hash'] ?? password_hash(random_bytes(16), PASSWORD_DEFAULT);
$ok = $password !== '' && strlen($password) <= 72 && password_verify($password, $hash) && $user !== null;

if (!$ok) {
    note_attempt('login', $email !== '' ? substr($email, 0, 254) : null);
    fail('Wrong email, username or password', 401);
}
db()->prepare("DELETE FROM login_attempts WHERE kind = 'login' AND (ip = ? OR email = ?)")->execute([client_ip(), $email]);

if ($user['email_confirmed_at'] === null) {
    json_out(['error' => 'Confirm your email first: check your inbox for the link.', 'code' => 'unconfirmed'], 403);
}
if (password_needs_rehash($user['password_hash'], PASSWORD_DEFAULT)) {
    db()->prepare('UPDATE users SET password_hash = ? WHERE id = ?')->execute([password_hash($password, PASSWORD_DEFAULT), $user['id']]);
}

login_session($user);
unset($_SESSION['csrf']);
json_out(['ok' => true, 'csrf' => csrf_token(), 'user' => user_public($user), 'admin' => $user['role'] === 'admin']);
