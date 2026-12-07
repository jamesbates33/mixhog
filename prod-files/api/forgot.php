<?php
// POST email  ->  emails a password reset link if the account exists. Same answer either way.
require __DIR__ . '/_bootstrap.php';
require_method('POST');
require_turnstile();

$email = clean_email($_POST['email'] ?? '');
rate_limit('email', 5, 60, $email, 3);
note_attempt('email', $email);
$user = user_by_email($email);
if ($user) {
    send_reset_email($user);
}
json_out(['ok' => true]);
