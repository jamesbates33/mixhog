<?php
// Public: the newest plugin installer, for Settings → Mix bus plugin in local storage mode
// (no account). Members get the same through admin.php?action=plugin, with their link status.
require __DIR__ . '/_bootstrap.php';
require_method('GET');
json_out(['download' => latest_installer()]);
