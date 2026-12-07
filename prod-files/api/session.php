<?php
// Who is logged in on this browser?
require __DIR__ . '/_bootstrap.php';
require_method('GET');

$u = current_user();
json_out([
    'user'  => $u ? user_public($u) : null,
    'admin' => $u !== null && $u['role'] === 'admin',
    'csrf'  => $u ? csrf_token() : null,
    'storage' => $u ? storage_info($u) : null,
]);
