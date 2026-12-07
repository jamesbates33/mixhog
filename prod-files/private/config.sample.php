<?php
// Copy this file to config.php (same folder) and fill in your details.
// This folder must NOT be publicly reachable. Best: put it one level ABOVE your
// web root (next to public_html). If it has to live inside the web root, the
// .htaccess in this folder blocks access on Apache/LiteSpeed.
return [
    'db' => [
        'host'    => 'localhost',
        'name'    => 'mixhog',
        'user'    => 'mixhog_user',
        'pass'    => 'CHANGE_ME',
        'charset' => 'utf8mb4',
    ],

    // Admin passcode hash. Leave empty and visit /api/setup.php once to set
    // the passcode (it is saved hashed to private/passcode.hash), OR paste a
    // hash here, generated with:  php -r 'echo password_hash("6565", PASSWORD_DEFAULT);'
    'passcode_hash' => '',

    // Max album-track MP3 upload size in MB. Your PHP upload_max_filesize / post_max_size
    // must be at least this big (see public/api/.user.ini).
    'max_upload_mb' => 60,

    // Max reference track size in MB (MP3, WAV or FLAC). A 4-minute 24-bit
    // 44.1 kHz WAV is about 60 MB; FLAC is roughly half that.
    'max_ref_mb' => 250,

    // Brute-force protection: failed logins allowed per IP per 15 minutes,
    // and failed logins allowed from ALL IPs combined per hour.
    'max_attempts_per_ip'  => 5,
    'max_attempts_global'  => 30,

    // Admin session length in hours.
    'session_hours' => 12,

    // Cloudflare Turnstile (bot check on log in / sign up / password reset). Make a widget for the
    // site in the Cloudflare dashboard → Turnstile. Leave both empty to switch the check off.
    'turnstile_site_key' => '',
    'turnstile_secret'   => '',
];
