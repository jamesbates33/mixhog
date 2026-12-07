<?php
// Privacy policy and terms of use: legal.php?p=privacy | legal.php?p=terms
// Plain language for the private beta. Have a solicitor review both before a public launch.
$cfg = [];
foreach ([dirname(__DIR__) . '/mixhog-private', dirname(__DIR__) . '/jambi-private', __DIR__ . '/private'] as $dir) {
    if (is_file($dir . '/config.php')) {
        $cfg = require $dir . '/config.php';
        break;
    }
}
$contact = (string)($cfg['contact_email'] ?? 'mail@mixhog.app');
$app = 'MixHog';
$appHost = parse_url((string)($cfg['app_url'] ?? 'https://mixhog.app'), PHP_URL_HOST) ?: 'mixhog.app';
$updated = '7 December 2026';
$page = ($_GET['p'] ?? '') === 'terms' ? 'terms' : 'privacy';
$e = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
$mail = '<a href="mailto:' . $e($contact) . '">' . $e($contact) . '</a>';
header('Cache-Control: no-cache');
?><!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title><?= $page === 'terms' ? 'Terms of use' : 'Privacy policy' ?> · <?= $e($app) ?></title>
  <meta name="robots" content="noindex">
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; background: #0a0e0f; color: #e6eeee; font: 16px/1.65 system-ui, -apple-system, "Segoe UI", sans-serif; }
    main { max-width: 760px; margin: 0 auto; padding: 40px 18px 80px; }
    a { color: #2dd4bf; }
    h1 { font-size: 30px; margin: 10px 0 4px; letter-spacing: -.01em; }
    h2 { font-size: 19px; margin: 34px 0 8px; }
    p, li { color: #c4d2d3; }
    ul { padding-left: 22px; }
    .meta { color: #7f9496; font-size: 14px; margin: 0 0 26px; }
    .nav { display: flex; gap: 16px; font-size: 14px; flex-wrap: wrap; }
    .box { background: #131a1c; border: 1px solid #1f2a2d; border-radius: 12px; padding: 14px 16px; margin: 18px 0; }
    table { border-collapse: collapse; width: 100%; font-size: 14px; }
    td, th { text-align: left; vertical-align: top; padding: 8px 10px; border-bottom: 1px solid #1f2a2d; }
    th { color: #e6eeee; font-weight: 600; }
  </style>
</head>
<body>
<main>
  <p class="nav"><a href="./">← Back</a><a href="legal.php?p=privacy">Privacy policy</a><a href="legal.php?p=terms">Terms of use</a></p>
<?php if ($page === 'privacy'): ?>
  <h1>Privacy policy</h1>
  <p class="meta">Last updated <?= $e($updated) ?> · applies to <?= $e($app) ?> (<?= $e($appHost) ?>), the <?= $e($app) ?> plug-in and the Jambi album site (jambi.co.uk), which runs on the same software</p>

  <div class="box">The short version: we store what you need to use the app (your email, your uploads and the analysis of them), nothing for advertising, and no tracking: just anonymous daily usage counts. Your files are private unless you publish a project. Projects you keep in your browser never reach us at all, and with a free account your audio stays in your browser too. You can download your data or delete your account at any time from <b>Account</b>.</div>

  <h2>Who we are</h2>
  <p><?= $e($app) ?> is a free, open-source project run by Jambi, a musician based in the United Kingdom. We are the data controller for the personal data described here. Contact us at <?= $mail ?>.</p>

  <h2>What we store and why</h2>
  <table>
    <tr><th>Data</th><th>Why</th><th>Lawful basis (UK GDPR)</th></tr>
    <tr><td>Email address</td><td>Your login, account emails (confirmation, password reset, publishing decisions)</td><td>Contract</td></tr>
    <tr><td>Password</td><td>Logging in. Stored only as a one-way bcrypt hash; we can't read it</td><td>Contract</td></tr>
    <tr><td>Audio you upload, covers, lyrics, project and track details</td><td>Providing the service: storing, playing and analysing your mixes</td><td>Contract</td></tr>
    <tr><td>Saved analyses (loudness, tonal balance and similar numbers)</td><td>Reports, comparisons between bounces, the plug-in's album view</td><td>Contract</td></tr>
    <tr><td>Whether your account has cloud storage, when you agreed to these terms, last login</td><td>Running the service and keeping a record of consent</td><td>Legitimate interests</td></tr>
    <tr><td>IP address and email of failed logins and email requests</td><td>Stopping password guessing and email abuse. Deleted after 24 hours</td><td>Legitimate interests</td></tr>
    <tr><td>Plug-in link</td><td>Letting the plug-in read your own projects. Stored only as a one-way hash</td><td>Contract</td></tr>
  </table>
  <p>We don't sell or share your data, use it for advertising, or use your audio to train anything.</p>

  <h2>Your audio</h2>
  <ul>
    <li><b>Free accounts:</b> your audio is never uploaded. It stays in the browser you added it in (see "Projects stored in your browser" below); we only store each file's name and size, with your project and track details and analyses. Deleting your account also clears the audio from the browser you delete it in.</li>
    <li><b>Accounts with cloud storage</b> (which we give to beta testers and friends; it isn't for sale): uploads are stored privately on our server. Only you can play or download them, unless you publish the project.</li>
    <li>WAV files are converted to FLAC in your browser before uploading. FLAC is lossless: the audio is identical, the file is about half the size. 32-bit float WAVs are stored as 24-bit.</li>
    <li>When a new bounce of a track replaces the old one, the old file is deleted. We keep the analysis of the current and the previous bounce for comparison, and delete older ones.</li>
    <li>Reference tracks are always private, even in a published project.</li>
    <li>Published projects can be played by anyone, and their title, artist, cover, track names and lyrics are public. Bounce numbers, analyses and references are never shown.</li>
  </ul>

  <h2>Projects stored in your browser</h2>
  <p>You can use the app without an account. Projects you make that way, including their audio, analyses and covers, are stored by your browser on your own device and are never sent to us. They can only be opened in that browser, by anyone who uses it on that device. Clearing the site's data in your browser deletes them for good; you can add your files again to rebuild a project.</p>

  <h2>Anonymous usage counts</h2>
  <p>To see which features get used and to spot bugs, the app counts events such as "a track was analysed", "the Album tab was opened" or "the plug-in was downloaded". We keep daily totals only, never who did what. To count how many different people used a feature on a day, we combine your IP address and browser name with a random key that is replaced every day, and keep only the scrambled result. The key and the scrambled results are deleted the next day, so they can't be used to recognise you over time, and your IP address itself is never stored. If a page hits an error, we keep the error message with anything that could identify you removed (web addresses, file names, quoted text and email addresses). No cookies are used for this, and your own projects, files and titles are never included. Lawful basis: legitimate interests (keeping the app working and improving it).</p>

  <h2>Who processes data for us</h2>
  <ul>
    <li><b>Krystal Hosting Ltd</b> (UK): our web host. Stores the site, database and files, and sends our emails (through their mail relay, MailChannels).</li>
    <li><b>Cloudflare, Inc.</b>: sits in front of the site for speed and protection, so it sees visitors' IP addresses and requests. It may set a strictly necessary security cookie. We use Cloudflare's own traffic statistics (worked out from those requests, with no script, no cookies and no tracking across sites), and Cloudflare Turnstile, a bot check on the log in, sign up and password reset forms that looks at your browser and connection to tell people from bots.</li>
  </ul>
  <p>Cloudflare may process data outside the UK, relying on the UK's approved safeguards for international transfers. Fonts and everything else the pages need are served from our own server. The only third-party script is Cloudflare's bot check, and it loads only when you open the log in or sign up form. There are no advertising trackers.</p>

  <h2>Cookies and local storage</h2>
  <p>One cookie, <code>mixhog_session</code>, keeps you logged in. It's strictly necessary, so we don't ask for consent. Your browser's storage keeps a few preferences on your device only (for example whether the track list is collapsed, and whether you've made a project in your browser), plus any projects you keep in your browser (see above). No analytics or advertising cookies.</p>

  <h2>How long we keep it</h2>
  <p>Until you delete your account (or we delete it, see the Terms). Deleting an account removes your email, projects, tracks, references, analyses and files straight away. Our host keeps backups for a limited period, after which deleted data is gone from those too.</p>

  <h2>Your rights</h2>
  <ul>
    <li><b>Access and portability:</b> Account → <b>Download my data</b> gives you everything we store about you as a file. Your audio files download from your projects.</li>
    <li><b>Erasure:</b> Account → <b>Delete account</b>.</li>
    <li><b>Correction:</b> change your password in Account; email us to change anything else, such as your email address.</li>
    <li><b>Objection and restriction:</b> email us.</li>
    <li>If you're unhappy with how we handle your data, please tell us first. You can also complain to the Information Commissioner's Office: <a href="https://ico.org.uk/make-a-complaint/">ico.org.uk</a>.</li>
  </ul>

  <h2>Children</h2>
  <p>The app isn't for anyone under 13.</p>

  <h2>Changes</h2>
  <p>If this policy changes in a way that matters, we'll email account holders before it applies.</p>
<?php else: ?>
  <h1>Terms of use</h1>
  <p class="meta">Last updated <?= $e($updated) ?> · <?= $e($app) ?> private beta</p>

  <div class="box">The short version: it's a free beta, so things may break or change. Only upload music you have the rights to, never publish music that isn't yours, and we'll take down anything that breaks these rules.</div>

  <h2>The beta</h2>
  <p><?= $e($app) ?> is free and in beta, run by Jambi, a musician in the UK. Anyone can use it without an account, or make a free account. Nothing is for sale; cloud storage on our server is something we give to beta testers and friends. The service is provided "as is": features may change, have bugs or stop, and we may end the beta. We'll give reasonable notice by email before switching anything off, so you can download your files.</p>
  <p>Analysis results (loudness, true peak, tonal balance and so on) are guides to help you mix. They're measured carefully, but check anything critical, such as delivery specs, with your own tools.</p>

  <h2>Your account</h2>
  <ul>
    <li>One account per person. Keep your password and plug-in link code to yourself.</li>
    <li>You must be 13 or over.</li>
    <li>You can delete your account at any time from Account → Delete account.</li>
  </ul>

  <h2>Your music and content</h2>
  <ul>
    <li><b>You keep all rights</b> to what you upload. You give us permission to store, convert (WAV to FLAC), analyse and play it back to you, only to provide the service. If you publish a project, you also give permission for anyone to stream it, and download it if you turn downloads on, until you unpublish it.</li>
    <li><b>Only upload what you have the right to use.</b> Reference tracks (commercial songs you compare against) are for your own private analysis: they are never shared or published, and you shouldn't upload them anywhere they could be.</li>
    <li><b>Only publish music you own or are licensed to publish.</b> When you ask to publish, you confirm that. During the beta we check every request by hand before it goes public.</li>
    <li>No illegal, hateful, abusive or sexually explicit content, and nothing that infringes someone else's rights.</li>
  </ul>

  <h2>Storage</h2>
  <p>Free accounts keep their audio in the browser, so they use none of our storage; your browser and device decide how much fits. Browsers delete it when you clear your browsing data (cookies and site data), and some (Safari in particular) may clear it if you don't visit for a while, so keep your own copies of your bounces. Accounts with cloud storage have a limit on our server (500 MB unless we've agreed more), shown in the bar at the top of the app. Tracks and references both count. We may change limits, and will tell you first if a change affects files you already have.</p>

  <h2>Reporting content and copyright takedown</h2>
  <p>If you think a published project infringes your copyright or breaks these terms, email <?= $mail ?> (or use <b>Report a problem</b> on the project's page) with:</p>
  <ul>
    <li>a link to the project and the track(s) concerned,</li>
    <li>the work you believe is infringed and why,</li>
    <li>your name and contact details, and a statement that the information is accurate and that you own the rights or are authorised to act for the owner.</li>
  </ul>
  <p>We'll act quickly: usually by taking the project down while we look into it, and telling the uploader, who can respond. Accounts that repeatedly infringe will be closed.</p>

  <h2>Our rights</h2>
  <p>We may unpublish a project, disable an account or delete it if these terms are broken, or to protect the service or other people. A disabled account can still log in to delete its files.</p>

  <h2>Liability</h2>
  <p>As a free beta, we're not liable for lost files, lost work or indirect losses: keep your own copies of your mixes and masters. Nothing in these terms limits liability that can't be limited by law, or your statutory rights.</p>

  <h2>The plug-in</h2>
  <p>The <?= $e($app) ?> plug-in and standalone app are free. The plug-in is open source software built with JUCE under the AGPLv3 licence; using it doesn't change these terms.</p>

  <h2>Law</h2>
  <p>These terms are governed by the law of England and Wales. Questions: <?= $mail ?>.</p>
<?php endif; ?>
</main>
</body>
</html>
