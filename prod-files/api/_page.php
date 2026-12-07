<?php
// Small standalone pages (email links, setup), styled like the site.
if (basename($_SERVER['SCRIPT_FILENAME'] ?? '') === '_page.php') {
    http_response_code(404);
    exit;
}

function page_start(string $title): void
{
    header('Content-Type: text/html; charset=utf-8');
    header('Cache-Control: no-store');
    header('Referrer-Policy: no-referrer'); // keep tokens in the URL out of Referer headers
    $t = htmlspecialchars($title);
    echo <<<HTML
<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>$t</title>
<style>
body{background:#0b0f10;color:#e6eeee;font:16px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px;box-sizing:border-box}
form,div.box{background:#131a1c;padding:28px;border-radius:14px;width:min(360px,100%);box-sizing:border-box;border:1px solid #1f2a2d}
h2{margin-top:0}
label{display:block;font-size:14px;color:#9fb1b2}
input{width:100%;box-sizing:border-box;padding:10px;margin:6px 0 14px;background:#0b0f10;border:1px solid #2a3739;color:#e6eeee;border-radius:8px;font-size:16px}
button{width:100%;padding:11px;border:0;border-radius:8px;background:#2dd4bf;color:#04201c;font-weight:600;font-size:15px;cursor:pointer}
p{color:#9fb1b2;font-size:14px;line-height:1.5} a{color:#2dd4bf} .err{color:#f87171}
</style></head><body>
HTML;
}

function page_end(): void
{
    echo "</body></html>\n";
    exit;
}

function page_message(string $title, string $message, bool $error = false): void
{
    page_start($title);
    echo '<div class="box"><h2>' . htmlspecialchars($title) . '</h2><p' . ($error ? ' class="err"' : '') . '>'
        . htmlspecialchars($message) . '</p><p><a href="' . htmlspecialchars(app_url()) . '/">Go to the site</a></p></div>';
    page_end();
}
