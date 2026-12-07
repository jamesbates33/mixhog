<?php
// Admin: the anonymous usage counter (api/ping.php), last 30 days.
//   GET -> { days: [YYYY-MM-DD…], events: { name: { count: [...], uniques: [...] } }, errors: [{ message, count, last }] }
require __DIR__ . '/_bootstrap.php';
require_method('GET');
require_admin();

$days = [];
for ($i = 29; $i >= 0; $i--) {
    $days[] = date('Y-m-d', strtotime("-$i days"));
}
$index = array_flip($days);
$events = [];
$errors = [];
try {
    $stmt = db()->prepare('SELECT day, event, count, uniques FROM usage_daily WHERE day >= ? ORDER BY day');
    $stmt->execute([$days[0]]);
    foreach ($stmt->fetchAll() as $r) {
        $e = $r['event'];
        $events[$e] ??= ['count' => array_fill(0, 30, 0), 'uniques' => array_fill(0, 30, 0)];
        $i = $index[$r['day']] ?? null;
        if ($i !== null) {
            $events[$e]['count'][$i] = (int)$r['count'];
            $events[$e]['uniques'][$i] = (int)$r['uniques'];
        }
    }
    $stmt = db()->prepare('SELECT message, SUM(count) AS count, MAX(day) AS last FROM usage_errors WHERE day >= ? GROUP BY message ORDER BY count DESC LIMIT 30');
    $stmt->execute([$days[0]]);
    $errors = array_map(fn($r) => ['message' => $r['message'], 'count' => (int)$r['count'], 'last' => $r['last']], $stmt->fetchAll());
} catch (PDOException $e) {
    fail('Usage tables missing: run migrations/013_usage.sql', 500);
}
json_out(['days' => $days, 'events' => $events, 'errors' => $errors]);
