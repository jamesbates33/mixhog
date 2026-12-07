/* Admin tab (role admin only): server storage against the hosting budget, and the users list
   (cloud storage on / off, storage limit, disable / enable, delete). Server side: api/users.php.
   Publish requests live in the same tab (projects.js). */
(() => {
  'use strict';
  const A = window.JAMBI_APP;
  if (!A) return;
  const { $, h, toast, post, getJSON, state } = A;

  const MB = 1048576, GB = 1024 * MB;
  const size = (b) => (b >= GB ? (b / GB).toFixed(2) + ' GB' : (b / MB).toFixed(b < 10 * MB ? 1 : 0) + ' MB');
  const day = (s) => (s ? String(s).slice(0, 10) : 'never');

  function renderServer(sv) {
    const pct = Math.min(100, (sv.used / sv.budget) * 100);
    $('#server-bar').style.width = pct.toFixed(1) + '%';
    $('#server-bar').parentElement.parentElement.classList.toggle('warn', sv.warn);
    $('#server-text').textContent = `${size(sv.used)} of ${size(sv.budget)} (${pct.toFixed(1)}%)`;
    $('#server-hint').textContent = sv.warn
      ? 'Over 80% of the budget: time to lower limits, clear old uploads or move storage to another service before it reaches 10 GB.'
      : 'Shared hosting: storage moves to another service once it gets near the budget.';
  }

  function renderUsers(users) {
    const ul = $('#user-list');
    ul.innerHTML = '';
    $('#users-count').textContent = `${users.length} account${users.length === 1 ? '' : 's'}`;
    users.forEach((u, i) => {
      const admin = u.role === 'admin';
      const pct = u.limit ? Math.min(100, (u.used / u.limit) * 100) : 0;
      const badges = [h('span', { class: 'badge ' + (admin ? 'open' : ''), text: u.role })];
      if (!admin) badges.push(u.plan === 'free'
        ? h('span', { class: 'badge', title: 'Free account: projects and analyses here, audio in their browser', text: 'free' })
        : h('span', { class: 'badge open', title: 'Cloud storage: their audio is on the server', text: 'cloud' }));
      if (u.disabled) badges.push(h('span', { class: 'badge danger-badge', text: 'disabled' }));
      if (!u.confirmed) badges.push(h('span', { class: 'badge', text: 'email not confirmed' }));
      const meta = [
        u.code ? `code ${u.code}${u.note ? ' (' + u.note + ')' : ''}` : null,
        `${u.projects} project${u.projects === 1 ? '' : 's'}${u.published ? `, ${u.published} published` : ''}`,
        u.plugin ? 'plugin linked' : null,
        `joined ${day(u.created_at)}`,
        `last login ${day(u.last_login)}`,
      ].filter(Boolean).join(' · ');
      const storage = h('div', { class: 'user-storage' },
        h('i', null, h('b', { style: `width:${pct.toFixed(1)}%` })),
        h('span', { class: 'mono', text: u.plan === 'free' ? (u.used ? `audio in their browser · ${size(u.used)} still on the server` : 'audio in their browser') : u.limit ? `${size(u.used)} of ${size(u.limit)}` : `${size(u.used)} · unlimited` }));
      storage.classList.toggle('full', pct >= 90);

      const acts = h('div', { class: 'acts' });
      const extra = h('div', { class: 'user-extra', hidden: true });
      if (!admin) {
        const act = (fields, msg) => post('api/users.php', fields)
          .then((res) => { render(res); if (msg) toast(msg); })
          .catch((err) => toast(err.message, true));
        // limit
        const limitIn = h('input', { class: 'text-in mono', inputmode: 'numeric', placeholder: 'unlimited', value: u.limit ? String(Math.round(u.limit / MB)) : '', 'aria-label': 'Storage limit in MB' });
        const limitForm = h('form', { class: 'row', style: 'align-items:center;gap:6px' },
          h('label', { class: 'hint', style: 'margin:0', text: 'Limit (MB)' }), limitIn,
          h('button', { class: 'btn small', type: 'submit', text: 'Set' }));
        limitForm.addEventListener('submit', (e) => { e.preventDefault(); act({ action: 'set_limit', id: u.id, limit_mb: limitIn.value.trim() }, 'Limit saved'); });
        // delete, confirmed by typing the email
        const confirmIn = h('input', { class: 'text-in', placeholder: u.email, autocomplete: 'off', 'aria-label': 'Type the email to confirm' });
        const delForm = h('form', { class: 'row', style: 'align-items:center;gap:6px' },
          h('label', { class: 'hint', style: 'margin:0', text: 'Type the email to delete everything:' }), confirmIn,
          h('button', { class: 'btn small danger', type: 'submit', text: 'Delete account' }));
        delForm.addEventListener('submit', (e) => { e.preventDefault(); act({ action: 'delete', id: u.id, confirm: confirmIn.value }, `Deleted ${u.email}`); });
        extra.append(...(u.plan === 'free' ? [] : [limitForm]), delForm);
        // cloud storage is a gift (friends, beta testers); taking it back asks twice
        const free = u.plan === 'free';
        let armed = false;
        const planBtn = h('button', { class: 'btn small' + (free ? ' primary' : ''), type: 'button', text: free ? 'Give cloud storage' : 'Remove cloud',
          title: free ? 'Their new tracks and references upload to the server (500 MB), on any device' : 'New tracks stay in their browser again; files already uploaded stay until they delete them' });
        planBtn.addEventListener('click', () => {
          if (!free && !armed) { armed = true; planBtn.textContent = 'Sure?'; setTimeout(() => { armed = false; planBtn.textContent = 'Remove cloud'; }, 3000); return; }
          act({ action: 'set_plan', id: u.id, plan: free ? 'beta' : 'free' }, free ? `Cloud storage on for ${u.email}` : `Cloud storage off for ${u.email}`);
        });
        acts.append(planBtn,
          h('button', { class: 'btn small', type: 'button', text: 'Manage', onclick: () => { extra.hidden = !extra.hidden; } }),
          h('button', { class: 'btn small' + (u.disabled ? ' primary' : ''), type: 'button', text: u.disabled ? 'Enable' : 'Disable',
            onclick: () => act({ action: 'set_disabled', id: u.id, disabled: u.disabled ? '0' : '1' }, u.disabled ? 'Enabled' : 'Disabled') }));
      }
      ul.append(h('li', { class: u.disabled ? 'dim' : '' },
        h('span', { class: 'num', text: i + 1 }),
        h('div', null,
          h('div', null, h('span', { text: u.email }), u.username ? h('span', { class: 'hint', text: `  ${u.username}` }) : null, ...badges),
          h('div', { class: 'meta', text: meta }),
          storage, extra),
        acts));
    });
  }

  function render(res) { renderServer(res.server); renderUsers(res.users); }
  async function load() {
    try { render(await getJSON('api/users.php')); } catch (e) { toast('Could not load users: ' + e.message, true); }
  }

  document.addEventListener('jambi:admin', () => {
    if (!(state.session && state.session.admin)) return;
    $('#tab-manage').hidden = false;
    if (state.tab === 'manage') load();
  });
  document.addEventListener('jambi:tab', (e) => { if (e.detail === 'manage') load(); });
})();
