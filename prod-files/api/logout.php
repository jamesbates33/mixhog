<?php
require __DIR__ . '/_bootstrap.php';
require_method('POST');
require_login();
end_session();
json_out(['ok' => true]);
