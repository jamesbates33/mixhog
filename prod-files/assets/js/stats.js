/* Admin → Usage: the anonymous usage counter (api/ping.php), last 30 days. Server side: api/stats.php.
   Counts are events; "people" are distinct visitors on a day (a daily-salted hash, so the same person
   on two days counts twice: there's no way to add days up). */
(() => {
  'use strict';
  const A = window.JAMBI_APP;
  if (!A) return;
  const { $, h, getJSON, state } = A;

  const LABELS = [
    ['open_local', 'Opened, no account'],
    ['open_account', 'Opened, logged in'],
    ['local_project', 'Projects made on a device'],
    ['project', 'Projects made in an account'],
    ['tracks_added', 'Tracks added'],
    ['analysis', 'Tracks analysed'],
    ['ref_added', 'References added'],
    ['album_view', 'Album tab opened'],
    ['compare', 'Compare opened'],
    ['plugin_download', 'Plugin downloads'],
    ['signup', 'Sign-ups'],
    ['js_error', 'Script errors'],
  ];
  const sum = (a, from = 0) => a.slice(from).reduce((x, y) => x + y, 0);

  function spark(values) {
    const max = Math.max(1, ...values);
    const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${20 - (v / max) * 18}`).join(' ');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 100 22');
    svg.setAttribute('preserveAspectRatio', 'none');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    line.setAttribute('points', pts);
    svg.append(line);
    return svg;
  }

  function render(d) {
    const body = $('#stats-body');
    body.innerHTML = '';
    const zero = { count: Array(30).fill(0), uniques: Array(30).fill(0) };
    const rows = LABELS.map(([key, label]) => {
      const e = d.events[key] || zero;
      const week = sum(e.uniques, 23);
      return h('tr', { class: sum(e.count) ? '' : 'zero' },
        h('td', { text: label }),
        h('td', { class: 'num mono', text: e.count[29] }),
        h('td', { class: 'num mono', text: sum(e.count, 23) }),
        h('td', { class: 'num mono', text: sum(e.count) }),
        h('td', { class: 'num mono', text: e.uniques[29] }),
        h('td', { class: 'num mono', text: (week / 7).toFixed(1) }),
        h('td', null, spark(e.count)));
    });
    body.append(h('div', { class: 'stats-wrap' }, h('table', { class: 'res usage-table' },
      h('thead', null, h('tr', null,
        h('th', { text: 'Event' }), h('th', { class: 'num', text: 'Today' }), h('th', { class: 'num', text: '7 days' }),
        h('th', { class: 'num', text: '30 days' }),
        h('th', { class: 'num', text: 'People today', title: 'Different visitors today' }),
        h('th', { class: 'num', text: 'People / day', title: 'Average different visitors a day over the last 7 days' }),
        h('th', { text: '30 days', title: `${d.days[0]} to ${d.days[29]}` }))),
      h('tbody', null, rows))));
    if (d.errors.length) {
      body.append(h('div', { class: 'stats-errors' },
        h('h4', { text: 'Script errors (30 days)' }),
        h('ul', { class: 'plain' }, d.errors.map((e) => h('li', null,
          h('span', { class: 'mono', text: `${e.count}× · last ${e.last}` }), e.message)))));
    }
    body.append(h('p', { class: 'hint', text: 'Visits, referrers and countries are in Cloudflare Web Analytics. Nothing here identifies anyone: no IPs, file names or cookies.' }));
  }

  async function load() {
    try { render(await getJSON('api/stats.php')); }
    catch (e) { $('#stats-body').innerHTML = ''; $('#stats-body').append(h('p', { class: 'hint', text: 'Could not load usage: ' + e.message })); }
  }

  document.addEventListener('jambi:admin', () => {
    if (!(state.session && state.session.admin) || state.local) return;
    if (state.tab === 'manage') load();
  });
  document.addEventListener('jambi:tab', (e) => { if (e.detail === 'manage' && state.session && state.session.admin && !state.local) load(); });
})();
