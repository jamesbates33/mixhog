<?php
// jambi.co.uk/admin.php: the album site's admin panel. Connect to MixHog, Sync the album, and choose
// what listeners see. First run asks for the setup code in the data folder's SETUP-CODE.txt.
require __DIR__ . '/album-lib.php';
$v = 2;
$adm = admin_info();
$mode = $adm['hash'] === '' ? 'setup' : (is_admin() ? 'panel' : 'login');
if ($mode === 'setup') {
    setup_code();   // make sure the file exists so the owner can read it
}
header('Cache-Control: no-store');
header('X-Frame-Options: DENY');
header('Referrer-Policy: same-origin');
?><!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Album admin</title>
  <link rel="stylesheet" href="album-assets/album.css?v=<?= $v ?>">
</head>
<body class="admin" data-mode="<?= $mode ?>" data-csrf="<?= $mode === 'panel' ? e(csrf_token()) : '' ?>">
<main class="wrap">
  <h1>Album admin</h1>
  <p class="sub"><a href="./">View the site</a></p>

<?php if ($mode === 'setup'): ?>
  <form class="card" id="setup-form" autocomplete="off">
    <h2>Set the admin password</h2>
    <p class="hint">First run: choose the password for this admin panel. To prove you own this hosting account, enter the
      8-character code from <b>SETUP-CODE.txt</b>. It's in cPanel → File Manager, in the <b><?= e(basename(data_dir())) ?></b> folder
      of your home folder (next to <code>public_html</code>, not inside it).</p>
    <p class="hint">The long album key from MixHog comes next, after this step.</p>
    <label class="field">Setup code (8 characters, from SETUP-CODE.txt)<input class="text-in mono" name="code" required autocomplete="off" spellcheck="false"></label>
    <label class="field">Password <small>at least <?= PASSWORD_MIN ?> characters</small><input class="text-in" type="password" name="password" autocomplete="new-password" maxlength="72"></label>
    <label class="field">Confirm password<input class="text-in" type="password" name="confirm" autocomplete="new-password" maxlength="72"></label>
    <button class="btn primary" type="submit">Set password</button>
    <p class="err" id="err"></p>
  </form>
<?php elseif ($mode === 'login'): ?>
  <form class="card" id="login-form">
    <h2>Log in</h2>
    <label class="field">Password<input class="text-in" type="password" name="password" autocomplete="current-password" maxlength="72" autofocus></label>
    <button class="btn primary" type="submit">Log in</button>
    <p class="err" id="err"></p>
  </form>
<?php else: ?>
  <section class="card" id="sync-card">
    <h2>Album</h2>
    <div class="row" id="album-row"></div>
    <div id="link-box">
      <p class="hint" id="link-status"></p>
      <div class="row" id="link-form-row">
        <input class="text-in mono grow" id="link-key" placeholder="MIXHOGALBUM1.…" aria-label="Album key" autocomplete="off">
        <button class="btn" type="button" id="link-btn">Connect</button>
      </div>
      <p class="hint" id="link-help">On MixHog, open the album, then Settings → This project: <b>Show on jambi.co.uk</b>, then <b>Make album key</b>, and paste the key here.</p>
    </div>
    <div class="row" style="margin-top:12px">
      <button class="btn primary" type="button" id="sync-btn">Sync now</button>
      <span class="hint" id="sync-when"></span>
    </div>
    <div id="sync-progress" hidden><div class="bar"><i></i></div><div class="hint" id="sync-step"></div></div>
    <ul class="log" id="sync-log"></ul>
    <p class="err" id="sync-err"></p>
  </section>

  <form class="card" id="settings-form">
    <h2>What listeners see</h2>
    <label class="field">Note under the title <small>optional, e.g. "Pre-release preview: please don't share"</small><input class="text-in" name="note" maxlength="200"></label>
    <label class="switch"><input type="checkbox" name="show_bounce"> Show bounce numbers</label>
    <label class="switch"><input type="checkbox" name="downloads"> Allow downloads <small class="hint" style="margin:0">(each track can override this below)</small></label>
    <label class="switch"><input type="checkbox" name="gapless"> Play tracks back to back without gaps</label>
    <h2 style="margin-top:18px">Tracks</h2>
    <table class="tt"><thead><tr><th>#</th><th>Title</th><th>Bounce</th><th>Show</th><th>Download</th></tr></thead><tbody id="track-rows"></tbody></table>
    <p class="hint" id="no-tracks">Nothing synced yet.</p>
    <div class="row" style="margin-top:14px"><button class="btn primary" type="submit">Save</button><span class="err" id="settings-err" style="margin:0"></span></div>
  </form>

  <details class="card">
    <summary>Password and log out</summary>
    <form id="password-form" style="margin-top:10px">
      <label class="field">Current password<input class="text-in" type="password" name="current" autocomplete="current-password" maxlength="72"></label>
      <label class="field">New password<input class="text-in" type="password" name="password" autocomplete="new-password" maxlength="72"></label>
      <label class="field">Confirm new password<input class="text-in" type="password" name="confirm" autocomplete="new-password" maxlength="72"></label>
      <div class="row"><button class="btn" type="submit">Change password</button><button class="btn" type="button" id="logout-btn">Log out</button></div>
      <p class="err" id="password-err"></p>
    </form>
  </details>
<?php endif; ?>
</main>
<div class="toast" id="toast"></div>
<script src="album-assets/admin.js?v=<?= $v ?>"></script>
</body>
</html>
