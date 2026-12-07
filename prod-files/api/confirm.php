<?php
// Email confirmation link: GET ?t=token. Confirms the address and logs the user in.
require __DIR__ . '/_bootstrap.php';
require __DIR__ . '/_page.php';
require_method('GET');

$row = find_email_token((string)($_GET['t'] ?? ''), 'confirm');
if ($row === null) {
    page_message('Link expired', 'This confirmation link has expired or was already used. Log in to get a new one sent.', true);
}
$pdo = db();
$pdo->prepare('UPDATE email_tokens SET used_at = NOW() WHERE id = ?')->execute([$row['id']]);
$pdo->prepare('UPDATE users SET email_confirmed_at = COALESCE(email_confirmed_at, NOW()) WHERE id = ?')->execute([$row['user_id']]);
$stmt = $pdo->prepare('SELECT * FROM users WHERE id = ?');
$stmt->execute([$row['user_id']]);
$user = $stmt->fetch();
if ($user) {
    login_session($user);
}
header('Location: ' . app_url() . '/?welcome=1', true, 303);
exit;
