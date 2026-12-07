<?php
// POST email  ->  sends a new confirmation link if that account exists and isn't confirmed.
// Same answer either way, so it can't be used to find out who has an account.
require __DIR__ . '/_bootstrap.php';
require_method('POST');
require_turnstile();

$email = clean_email($_POST['email'] ?? '');
rate_limit('email', 5, 60, $email, 3);
note_attempt('email', $email);
$user = user_by_email($email);
if ($user && $user['email_confirmed_at'] === null) {
    send_confirm_email($user);
}
json_out(['ok' => true]);
