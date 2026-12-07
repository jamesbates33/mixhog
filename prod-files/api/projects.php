<?php
// Public: published projects, newest first. GET [?limit=N]
require __DIR__ . '/_bootstrap.php';
require_method('GET');
json_out(['projects' => published_projects((int)($_GET['limit'] ?? 60))]);
