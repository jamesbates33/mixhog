/* Accounts: log in / sign up (always a free account) / forgot password, the account bar, change password.
   The server side is api/login.php, signup.php, forgot.php,
   resend.php, account.php; email links land on api/confirm.php and api/reset.php. */
(() => {
  'use strict';
  const A = window.JAMBI_APP;
  if (!A) return;
  const { $, $$, h, toast, post, getJSON, state } = A;

  // ------------------------------------------------------------------ login dialog
  const dlg = $('#login-dialog'), form = $('#login-form');
  const MODES = {
    login: { title: 'Log in', submit: 'Log in', intro: '' },
    signup: { title: 'Sign up free', submit: 'Create account', intro: 'A free account keeps your project names, track details and analyses on our server, so you can log in and link the plugin. Your audio stays in this browser.' },
    forgot: { title: 'Reset password', submit: 'Email me a link', intro: 'Enter your account email and we\'ll send a link to choose a new password.' },
  };
  let mode = 'login', busy = false;

  function setMode(m) {
    mode = m;
    const M = MODES[m];
    $('#login-title').textContent = M.title;
    $('#login-submit').textContent = M.submit;
    $('#login-submit').hidden = false;
    $('#login-intro').textContent = M.intro;
    $('#login-intro').hidden = !M.intro;
    $('#login-err').textContent = '';
    $('#login-done').hidden = true;
    $('#login-resend').hidden = true;
    $$('[data-in]', dlg).forEach((el) => { el.hidden = !el.dataset.in.split(' ').includes(m); });
    form.password.autocomplete = m === 'signup' ? 'new-password' : 'current-password';
    // log in takes an email or a username; sign up and reset need the email
    $('#login-id-label').textContent = m === 'login' ? 'Email or username' : 'Email';
    form.email.type = m === 'login' ? 'text' : 'email';
    form.email.autocomplete = m === 'login' ? 'username' : 'email';
    form.password.placeholder = m === 'signup' ? 'At least 10 characters' : '';
    (form.email.value ? (m === 'forgot' ? form.email : form.password) : form.email).focus();
  }
  function done(message) {
    $('#login-err').textContent = '';
    $('#login-done').textContent = message;
    $('#login-done').hidden = false;
    $('#login-submit').hidden = true;
  }
  function open(m = 'login') {
    form.password.value = ''; form.confirm.value = ''; form.name.value = '';
    dlg.showModal();
    setMode(m);
    tsStart();
  }

  // ---- Cloudflare Turnstile (bot check), only when the site has a key (config turnstile_site_key).
  // Its script loads when this dialog first opens, so visitors who never log in never fetch it.
  // Tokens work once: every request takes the current one and the widget is reset afterwards.
  const TS_KEY = document.body.dataset.turnstile || '';
  let tsWidget = null, tsToken = '', tsLoading = null;
  const tsWaiters = [];
  function tsLoad() {
    if (!tsLoading) {
      tsLoading = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        s.async = true;
        s.onload = resolve;
        s.onerror = () => { tsLoading = null; s.remove(); reject(new Error('Couldn\'t load the bot check. Check your connection, or allow challenges.cloudflare.com in your blocker.')); };
        document.head.append(s);
      });
    }
    return tsLoading;
  }
  async function tsStart() {
    if (!TS_KEY || tsWidget !== null) return;
    try { await tsLoad(); } catch (e) { $('#login-err').textContent = e.message; return; }
    if (tsWidget !== null) return;
    const box = $('#login-turnstile');
    box.hidden = false;
    tsWidget = window.turnstile.render(box, {
      sitekey: TS_KEY, theme: 'dark', appearance: 'interaction-only',
      callback: (t) => { tsToken = t; tsWaiters.splice(0).forEach((f) => f(t)); },
      'expired-callback': () => { tsToken = ''; },
      'error-callback': () => { tsToken = ''; },
    });
  }
  // the fields to add to a request: { cf_token } (waits up to 15 s for the check to finish)
  async function botCheck() {
    if (!TS_KEY) return {};
    await tsStart();
    const t = tsToken || await new Promise((resolve) => { tsWaiters.push(resolve); setTimeout(() => resolve(''), 15000); });
    return { cf_token: t };
  }
  function tsReset() {
    tsToken = '';
    if (tsWidget !== null && window.turnstile) window.turnstile.reset(tsWidget);
  }

  $('#login-open').addEventListener('click', () => open('login'));
  $$('[data-open]').forEach((b) => b.addEventListener('click', () => open(b.dataset.open)));
  $('#login-cancel').addEventListener('click', () => dlg.close());
  $$('.login-links [data-mode]', dlg).forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  $('#login-resend').addEventListener('click', async () => {
    try {
      await post('api/resend.php', { email: form.email.value, ...await botCheck() });
      done('If that account still needs confirming, a new link is on its way. Check your spam folder too.');
    } catch (err) { $('#login-err').textContent = err.message; } finally { tsReset(); }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const email = form.email.value.trim();
    if (!email) { $('#login-err').textContent = mode === 'login' ? 'Enter your email or username' : 'Enter your email'; form.email.focus(); return; }
    if (mode !== 'login' && !email.includes('@')) { $('#login-err').textContent = 'Enter your email address'; form.email.focus(); return; }
    if (mode !== 'forgot' && !form.password.value) { $('#login-err').textContent = 'Enter your password'; form.password.focus(); return; }
    if (mode === 'signup') {
      if (form.password.value !== form.confirm.value) { $('#login-err').textContent = 'The two passwords don\'t match'; form.confirm.focus(); return; }
      if (!form.agree.checked) { $('#login-err').textContent = 'Please agree to the Terms and Privacy policy'; return; }
    }
    busy = true;
    $('#login-submit').disabled = true;
    $('#login-err').textContent = '';
    try {
      const bot = await botCheck();
      if (mode === 'login') {
        await post('api/login.php', { email, password: form.password.value, ...bot });
        // reload into your own project (the public page shows the featured one)
        location.href = location.pathname;
        return;
      } else if (mode === 'signup') {
        await post('api/signup.php', { name: form.name.value.trim(), email, password: form.password.value, confirm: form.confirm.value, agree: '1', ...bot });
        form.password.value = ''; form.confirm.value = '';
        A.ping('signup');
        done(`Account created. We've emailed a confirmation link to ${email}: open it to finish signing up (check spam if it doesn't arrive in a few minutes).`);
      } else {
        await post('api/forgot.php', { email, ...bot });
        done(`If ${email} has an account, a reset link is on its way. It works for 1 hour.`);
      }
    } catch (err) {
      $('#login-err').textContent = err.message;
      if (err.code === 'unconfirmed') $('#login-resend').hidden = false;
    } finally { busy = false; $('#login-submit').disabled = false; tsReset(); }
  });

  // ------------------------------------------------------------------ account bar
  let me = null;
  function showUser(s) {
    me = s && s.user;
    const bar = $('#admin-bar');
    const local = !!(s && s.local);
    $('#login-open').hidden = !!me || local;
    bar.hidden = !me && !local;
    $('#account-btn').hidden = $('#logout-btn').hidden = !me;
    const text = $('#bar-text');
    text.innerHTML = '';
    // never the email here (people share their screen and record videos): the display name if set
    const who = me && me.username ? `  ${me.username}` : '';
    if (local) text.append(h('strong', { text: 'ON THIS DEVICE' }), who);
    if (!me) return;
    if (!local) text.append(h('strong', { text: s.admin ? 'ADMIN' : me.plan === 'free' ? 'FREE' : 'CLOUD' }), who);
    $('#account-email').textContent = 'hidden';
    $('#account-email-show').hidden = false;
    $('#delete-account').hidden = !!s.admin;
  }
  document.addEventListener('jambi:session', (e) => { showUser(e.detail); if (e.detail && e.detail.storage) showMeter(e.detail.storage); });
  document.addEventListener('jambi:storage', (e) => showMeter(e.detail));

  // storage meter in the bar: "123 MB of 500 MB" (admin: no limit, just the total)
  const MB = 1048576;
  const fmtMB = (b) => (b >= 1024 * MB ? (b / 1024 / MB).toFixed(2) + ' GB' : (b / MB).toFixed(b < 10 * MB ? 1 : 0) + ' MB');
  function showMeter(st) {
    const el = $('#storage-meter');
    if (!st || !el) return;
    el.hidden = false;
    // in the browser, the "limit" is the browser's own estimate (Chrome and Firefox report a rounded
    // figure such as 2 GB on purpose, so sites can't fingerprint the disk). Show just what's used,
    // and the bar only when that estimate says space is running out.
    const tight = !!(st.local && st.limit && st.limit - st.used < 300 * 1048576);
    const showLimit = st.limit && (!st.local || tight);
    const pct = showLimit ? Math.min(100, (st.used / st.limit) * 100) : 0;
    el.querySelector('span').textContent = showLimit ? `${fmtMB(st.used)} of ${fmtMB(st.limit)}` : st.local ? `${fmtMB(st.used)} in this browser` : `${fmtMB(st.used)} used`;
    const bar = el.querySelector('i');
    bar.hidden = !showLimit;
    bar.firstElementChild.style.width = pct.toFixed(1) + '%';
    el.classList.toggle('full', pct >= 90);
    el.title = st.local
      ? `Stored in this browser: ${fmtMB(st.used)}${st.limit ? ` (room for about ${fmtMB(Math.max(0, st.limit - st.used))} more)` : ''}. Nothing is uploaded. ${st.persisted ? 'The browser has agreed to keep it (it won\'t clear it on its own)' : 'The browser hasn\'t agreed to keep it yet, so it could clear it if the disk gets full'}; clearing this site's data (cookies and site data) deletes it.`
      : st.limit
      ? `Storage: ${fmtMB(st.used)} of ${fmtMB(st.limit)} (${fmtMB(Math.max(0, st.limit - st.used))} left). Tracks and references count; WAVs are stored as FLAC.`
      : `Storage used by your tracks and references: ${fmtMB(st.used)}`;
  }
  if (state.session) showUser(state.session);

  $('#logout-btn').addEventListener('click', async () => {
    try { await post('api/logout.php', {}); } catch (e) { /* ignore */ }
    location.href = location.pathname;
  });

  // ------------------------------------------------------------------ account dialog
  const adlg = $('#account-dialog'), aform = $('#account-form');
  $('#account-btn').addEventListener('click', () => {
    aform.reset();
    aform.display_name.value = (me && me.username) || '';
    $('#account-email').textContent = 'hidden';
    $('#account-email-show').hidden = false;
    $('#account-err').textContent = '';
    adlg.showModal();
    aform.display_name.focus();
  });
  $('#account-email-show').addEventListener('click', () => {
    $('#account-email').textContent = me ? me.email : '';
    $('#account-email-show').hidden = true;
  });
  $('#account-name-save').addEventListener('click', async () => {
    $('#account-err').textContent = '';
    try {
      const res = await post('api/account.php', { action: 'name', name: aform.display_name.value.trim() });
      state.session.user = res.user;
      showUser(state.session);
      toast(res.user.username ? 'Username saved' : 'Username removed');
    } catch (err) { $('#account-err').textContent = err.message; }
  });
  aform.display_name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#account-name-save').click(); } });
  $('#account-close').addEventListener('click', () => adlg.close());
  aform.addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#account-err').textContent = '';
    try {
      if (aform.password.value !== aform.confirm_new.value) { $('#account-err').textContent = 'The two new passwords don\'t match'; aform.confirm_new.focus(); return; }
      const res = await post('api/account.php', { action: 'password', current: aform.current.value, password: aform.password.value, confirm_new: aform.confirm_new.value });
      state.csrf = res.csrf;
      adlg.close();
      toast('Password changed');
    } catch (err) { $('#account-err').textContent = err.message; }
  });

  // delete my account (the admin account can't delete itself)
  $('#delete-account-btn').addEventListener('click', async () => {
    $('#account-err').textContent = '';
    if (aform.del_confirm.value.trim() !== 'DELETE') { $('#account-err').textContent = 'Type DELETE to confirm'; aform.del_confirm.focus(); return; }
    try {
      await post('api/account.php', { action: 'delete', password: aform.del_password.value, confirm: 'DELETE' });
      // free account: its audio was kept in this browser
      if (state.deviceAudio && window.JAMBI_LOCAL) await window.JAMBI_LOCAL.clearDevice().catch(() => {});
      location.href = location.pathname + '?deleted=1';
    } catch (err) { $('#account-err').textContent = err.message; }
  });

  // Arriving from an email link
  const q = new URLSearchParams(location.search);
  if (q.has('welcome') || q.has('reset') || q.has('deleted')) {
    toast(q.has('welcome') ? 'Email confirmed. Welcome!' : q.has('deleted') ? 'Your account and everything in it has been deleted.' : 'Password changed. You\'re logged in.');
    history.replaceState(null, '', location.pathname);
  }

})();
