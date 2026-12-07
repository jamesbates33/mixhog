/* Settings → Mix bus plugin: installer download + the optional read-only link code. */
(() => {
  'use strict';
  const A = window.JAMBI_APP;
  if (!A) return;
  const { $, h, toast, fmtSize } = A;

  // One string to paste into the plugin: MIXHOG1.<base64url site address>.<token> (plugins before 1.1 only take JAMBI1.)
  const b64url = (s) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const linkCode = (token) => `MIXHOG1.${b64url(location.origin + location.pathname.replace(/[^/]*$/, ''))}.${token}`;

  function render(info, token) {
    const dl = $('#plugin-dl'), dlInfo = $('#plugin-dl-info');
    if (info.download) {
      dl.hidden = false; dl.href = info.download.url; dl.setAttribute('download', info.download.name);
      dlInfo.textContent = `${info.download.name} · ${fmtSize(info.download.size)} · ${info.download.modified}`;
    } else {
      dl.hidden = true;
      dlInfo.textContent = info.local ? 'The installer isn\'t available right now.' : 'No installer uploaded yet (put the built .exe in downloads/).';
    }
    // local storage mode: no account to link to; the plugin is fully usable on its own
    $('#plugin-link').hidden = !!info.local;
    if (info.local) {
      $('#plugin-unlink').hidden = true;
      $('#plugin-code').hidden = true;
      $('#plugin-link-status').textContent = 'The plugin works fully on its own: meters, reports, reference A/B and Overlap. Linking it to your album and references needs an account.';
      return;
    }
    $('#plugin-link-status').textContent = info.linked
      ? `Linked${info.linked_at ? ' since ' + info.linked_at : ''}. Making a new code unlinks the old one.`
      : 'Not linked. The plugin works on its own; link it to compare against your album and use your references.';
    $('#plugin-link').textContent = info.linked ? 'Make a new link code' : 'Make a link code';
    $('#plugin-unlink').hidden = !info.linked;
    const box = $('#plugin-code');
    box.innerHTML = '';
    box.hidden = !token;
    if (token) {
      const code = linkCode(token);
      const input = h('input', { class: 'text-in mono', readonly: true, value: code, 'aria-label': 'Link code', onfocus: (e) => e.target.select() });
      box.append(
        h('div', { class: 'row', style: 'align-items:center' }, input,
          h('button', { class: 'btn small', type: 'button', text: 'Copy', onclick: async () => {
            try { await navigator.clipboard.writeText(code); toast('Link code copied'); } catch (e) { input.select(); toast('Press Ctrl+C to copy'); }
          } })),
        h('p', { class: 'hint', text: 'Paste this into the plugin under Link. It is shown once. It only lets the plugin read your own projects, saved analyses and references; it cannot change anything. The plugin follows the project you last opened here.' }));
    }
  }

  async function refresh() {
    try { render(await A.getJSON('api/admin.php?action=plugin')); }
    catch (e) { $('#plugin-link-status').textContent = 'Could not load plugin status: ' + e.message; }
  }

  let wired = false;
  document.addEventListener('jambi:admin', () => {
    // every member links the plugin to their own account
    if (!$('#plugin-card')) return;
    refresh();
    if (wired) return;
    wired = true;
    $('#plugin-dl').addEventListener('click', () => A.ping('plugin_download'));
    $('#plugin-link').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try { const r = await A.post('api/admin.php', { action: 'plugin_token' }); render(r, r.token); }
      catch (err) { toast('Could not make a link code: ' + err.message, true); }
      finally { e.target.disabled = false; }
    });
    let armed = 0;
    $('#plugin-unlink').addEventListener('click', async (e) => {
      const b = e.target;
      if (Date.now() - armed > 3000) { armed = Date.now(); b.textContent = 'Sure?'; setTimeout(() => { b.textContent = 'Unlink'; }, 3000); return; }
      armed = 0;
      try { render(await A.post('api/admin.php', { action: 'plugin_unlink' })); toast('Plugin unlinked'); }
      catch (err) { toast('Could not unlink: ' + err.message, true); }
    });
  });
})();
