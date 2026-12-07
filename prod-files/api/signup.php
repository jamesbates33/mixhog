<?php
// POST name (optional username), email, password, confirm, agree  ->  creates a free account and emails a confirmation link.
require __DIR__ . '/_bootstrap.php';
require_method('POST');
require_turnstile();

rate_limit('signup', 10, 60);
$name = clean_username($_POST['name'] ?? '');
$email = clean_email($_POST['email'] ?? '');
$password = check_new_password($_POST['password'] ?? '');
if (!hash_equals($password, (string)($_POST['confirm'] ?? ''))) {
    fail('The two passwords don\'t match');
}
if (($_POST['agree'] ?? '') !== '1') {
    fail('Please agree to the Terms of use and Privacy policy');
}

$pdo = db();
$pdo->beginTransaction();
if (user_by_email($email) !== null) {
    $pdo->rollBack();
    note_attempt('signup');
    fail('There\'s already an account with that email. Log in, or reset your password.');
}
// always a free account (migration 014): projects on the server, audio in the browser.
// Cloud storage is given by the admin (Admin → Users → Give cloud storage).
try {
    $pdo->prepare('INSERT INTO users (email, display_name, password_hash, role, plan, storage_limit, terms_accepted_at) VALUES (?, ?, ?, ?, ?, ?, NOW())')
        ->execute([$email, $name === '' ? null : $name, password_hash($password, PASSWORD_DEFAULT), 'tester', 'free', 0]);
} catch (PDOException $e) {
    $pdo->rollBack();
    if (strpos($e->getMessage(), 'uq_display_name') === false) {
        throw $e;
    }
    fail('That username is taken'); // picked by someone else at the same moment
}
$pdo->commit();

$user = user_by_email($email);
$sent = send_confirm_email($user);
json_out(['ok' => true, 'sent' => $sent]);
