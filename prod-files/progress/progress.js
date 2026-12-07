// Progress tracker: projects (albums / EPs) of songs, each song with a Creative board and a Mix
// board, both blank to start.
//   Creative: the song structure (sections) as rows x the parts (Drums, Bass...) as columns; each
//             cell is ticked done or marked not in that section. Sections, parts and cells have
//             notes, in a side panel.
//   Mix:      blocks with a tick and a checklist of notes.
// Talks to ../api/progress.php, which returns the whole tracker after every change.
(function () {
  'use strict';

  const API = '../api/';
  const PRESETS = ['Drums', 'Bass', 'Guitars', 'Vocals', 'FX'];
  const SECTION_PRESETS = ['Intro', 'Verse', 'Pre-chorus', 'Chorus', 'Bridge', 'Solo', 'Breakdown', 'Outro'];
  const BOARDS = { creative: 'Creative', mix: 'Mix' };

  const state = { csrf: null, projects: [], songs: [], editing: null, editingNote: null, confirmDel: null, panel: null, focus: null };
  const app = document.getElementById('app');

  // ------------------------------------------------------------------ helpers

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  let toastTimer = 0;
  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
  }

  async function call(file, data) {
    const opts = { credentials: 'same-origin', headers: {} };
    if (data) {
      opts.method = 'POST';
      opts.body = new URLSearchParams(data);
      if (state.csrf) opts.headers['X-CSRF-Token'] = state.csrf;
    }
    let res, json;
    try {
      res = await fetch(API + file, opts);
      json = await res.json();
    } catch (e) {
      throw Object.assign(new Error('Network error, try again'), { status: 0 });
    }
    if (!res.ok) throw Object.assign(new Error(json.error || 'Something went wrong'), { status: res.status, json });
    return json;
  }

  /** A tracker change: send it, take the new state, redraw. */
  async function act(data) {
    try {
      const out = await call('progress.php', data);
      take(out);
      render();
      return out;
    } catch (e) {
      if (e.status === 401) return showLogin();
      toast(e.message);
      render();
      return null;
    }
  }

  function take(out) {
    state.songs = out.songs;
    state.projects = out.projects || [];
  }

  /** #song=ID&board=… · #project=ID · (nothing) = the projects list */
  function route() {
    const p = new URLSearchParams(location.hash.slice(1));
    const songId = Number(p.get('song')) || 0;
    const projectId = Number(p.get('project')) || 0;
    const board = BOARDS[p.get('board')] ? p.get('board') : 'creative';
    return {
      song: state.songs.find((s) => s.id === songId) || null,
      project: state.projects.find((x) => x.id === projectId) || null,
      board,
    };
  }

  function go(song, board) {
    location.hash = song ? `song=${song.id}&board=${board || 'creative'}` : '';
  }

  function count(blocks, board) {
    const list = blocks.filter((b) => b.board === board);
    return { done: list.filter((b) => b.done).length, total: list.length };
  }

  function bar(c, cls) {
    const pct = c.total ? Math.round((c.done / c.total) * 100) : 0;
    return h('div', { class: 'bar ' + (cls || ''), title: `${c.done} of ${c.total} done` },
      h('i', { style: `width:${pct}%` }));
  }

  function fraction(c) {
    return h('span', { class: 'frac mono' + (c.total && c.done === c.total ? ' full' : '') }, `${c.done}/${c.total}`);
  }

  /** Grows a textarea to fit its text. */
  function autosize(t) {
    t.style.height = 'auto';
    t.style.height = t.scrollHeight + 'px';
  }

  // ------------------------------------------------------------------ views

  function showLogin(msg) {
    state.csrf = null;
    const err = h('p', { class: 'err' }, msg || '');
    const email = h('input', { class: 'in', type: 'email', name: 'email', autocomplete: 'username', placeholder: 'Email', required: true });
    const pass = h('input', { class: 'in', type: 'password', name: 'password', autocomplete: 'current-password', placeholder: 'Password', required: true });
    const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Sign in');
    // Cloudflare Turnstile, when the site has a key (same check as the app's login)
    const tsKey = document.body.dataset.turnstile || '';
    const tsBox = h('div', { class: 'turnstile' });
    let tsWidget = null, tsToken = '';
    if (tsKey) {
      const go = () => {
        tsWidget = window.turnstile.render(tsBox, {
          sitekey: tsKey, theme: 'dark', appearance: 'interaction-only',
          callback: (t) => { tsToken = t; }, 'expired-callback': () => { tsToken = ''; },
        });
      };
      if (window.turnstile) go();
      else {
        const s = document.createElement('script');
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        s.async = true; s.onload = go;
        s.onerror = () => { err.textContent = 'Couldn\'t load the bot check. Check your connection or blocker.'; };
        document.head.append(s);
      }
    }
    const form = h('form', {
      class: 'login card',
      onsubmit: async (ev) => {
        ev.preventDefault();
        btn.disabled = true;
        err.textContent = '';
        try {
          if (tsKey && !tsToken) throw new Error('Wait a moment for the bot check, then try again.');
          const out = await call('login.php', { email: email.value, password: pass.value, ...(tsKey ? { cf_token: tsToken } : {}) });
          if (!out.admin) {
            err.textContent = 'This tracker is for the admin account only.';
            state.csrf = out.csrf;
            await call('logout.php', {}).catch(() => {});
            state.csrf = null;
            return;
          }
          state.csrf = out.csrf;
          await load();
        } catch (e) {
          err.textContent = e.message;
        } finally {
          btn.disabled = false;
          // tokens work once
          tsToken = '';
          if (tsWidget !== null && window.turnstile) window.turnstile.reset(tsWidget);
        }
      },
    }, h('h1', {}, 'Progress'), h('p', { class: 'muted' }, 'Sign in with your MixHog admin account.'), email, pass, tsBox, btn, err);
    app.replaceChildren(form);
    email.focus();
  }

  function header(right) {
    return h('header', { class: 'top' },
      h('a', { class: 'brand', href: '#' }, h('span', { class: 'logo' }), 'Progress'),
      h('div', { class: 'top-right' }, right,
        h('button', {
          class: 'link', type: 'button',
          onclick: async () => { await call('logout.php', {}).catch(() => {}); showLogin(); },
        }, 'Sign out')));
  }

  // ------------------------------------------------------------------ creative maths

  const cellKey = (sectionId, blockId) => `${sectionId}:${blockId}`;
  const partsOf = (s) => s.blocks.filter((b) => b.board === 'creative');
  const cellOf = (s, sectionId, blockId) => s.cells[cellKey(sectionId, blockId)] || { state: 'todo', notes: [] };

  /** Done cells out of the cells that count (not-used cells don't), optionally for one row or column. */
  function creativeStats(s, only) {
    let done = 0;
    let total = 0;
    for (const x of s.sections) {
      if (only && only.section && only.section !== x.id) continue;
      for (const b of partsOf(s)) {
        if (only && only.part && only.part !== b.id) continue;
        const st = cellOf(s, x.id, b.id).state;
        if (st === 'na') continue;
        total++;
        if (st === 'done') done++;
      }
    }
    return { done, total };
  }

  function boardStats(s, board) {
    return board === 'creative' ? creativeStats(s) : count(s.blocks, 'mix');
  }

  const NUMBERED = new Set(['verse', 'pre-chorus', 'chorus']);

  /** Verse 1, Verse 2…; Intro, then Intro 2 if there's already one. */
  function sectionName(s, base) {
    const esc = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`^${esc}(?: (\\d+))?$`, 'i');
    let max = 0;
    let plain = false;
    for (const x of s.sections) {
      const m = x.title.match(re);
      if (!m) continue;
      if (m[1]) max = Math.max(max, Number(m[1]));
      else plain = true;
    }
    const used = Math.max(max, plain ? 1 : 0);
    if (!NUMBERED.has(base.toLowerCase()) && used === 0) return base;
    return `${base} ${used + 1}`;
  }

  // ------------------------------------------------------------------ shared bits

  /** A heading that turns into a text box when clicked; saves on Enter or leaving the box. */
  function editableTitle(text, onSave) {
    const el = h('h1', {
      class: 'song-title', title: 'Click to rename',
      onclick: () => {
        const inp = h('input', { class: 'in title-in', value: text, maxlength: 200 });
        let finished = false;
        const done = async (save) => {
          if (finished) return;
          finished = true;
          const v = inp.value.trim();
          if (save && v && v !== text) await onSave(v);
          else render();
        };
        inp.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') done(true);
          if (ev.key === 'Escape') done(false);
        });
        inp.addEventListener('blur', () => done(true));
        el.replaceWith(inp);
        inp.focus();
        inp.select();
      },
    }, text);
    return el;
  }

  /** "Delete …" link that asks first. */
  function deleteLink(label, question, onDelete) {
    const del = h('button', {
      class: 'link danger', type: 'button',
      onclick: () => {
        del.replaceWith(h('span', { class: 'confirm' }, question + ' ',
          h('button', { class: 'link danger', type: 'button', onclick: onDelete }, 'Delete'),
          ' · ',
          h('button', { class: 'link', type: 'button', onclick: render }, 'Cancel')));
      },
    }, label);
    return del;
  }

  function sum(list) {
    return list.reduce((acc, c) => ({ done: acc.done + c.done, total: acc.total + c.total }), { done: 0, total: 0 });
  }

  const songsOf = (p) => state.songs.filter((s) => s.project_id === p.id);

  function totalsFor(songs) {
    return h('div', { class: 'totals' }, Object.keys(BOARDS).map((board) => {
      const c = sum(songs.map((s) => boardStats(s, board)));
      return h('div', { class: 'total' }, h('span', { class: 'muted' }, BOARDS[board]), fraction(c), bar(c, board));
    }));
  }

  function addForm(placeholder, button, onAdd) {
    const title = h('input', { class: 'in', name: 'title', placeholder, maxlength: 200, autocomplete: 'off' });
    return h('form', {
      class: 'add-song',
      onsubmit: async (ev) => {
        ev.preventDefault();
        if (!title.value.trim()) return title.focus();
        await onAdd(title.value);
      },
    }, title, h('button', { class: 'btn primary', type: 'submit' }, button));
  }

  function orderButtons(i, n, onMove, what) {
    const move = (dir) => (ev) => { ev.stopPropagation(); onMove(dir); };
    return h('div', { class: 'order' },
      h('button', { class: 'icon', type: 'button', title: `Move ${what} up`, disabled: i === 0, onclick: move(-1) }, '↑'),
      h('button', { class: 'icon', type: 'button', title: `Move ${what} down`, disabled: i === n - 1, onclick: move(1) }, '↓'));
  }

  // ------------------------------------------------------------------ projects (home)

  function renderProjects() {
    const add = addForm('New project, e.g. an album or EP', 'Add project', async (title) => {
      const out = await act({ action: 'add_project', title });
      if (out && out.new_id) location.hash = `project=${out.new_id}`;
    });
    const list = state.projects.length
      ? h('div', { class: 'songs' }, state.projects.map((p, i) => projectCard(p, i)))
      : h('p', { class: 'empty muted' }, 'No projects yet. Add your first one above.');
    app.replaceChildren(header(), h('h1', { class: 'page-title' }, 'Projects'), add, list);
  }

  function projectCard(p, i) {
    const songs = songsOf(p);
    const open = () => { location.hash = `project=${p.id}`; };
    return h('div', { class: 'song card', role: 'link', tabindex: 0, onclick: open,
      onkeydown: (ev) => { if (ev.key === 'Enter') open(); } },
      h('div', { class: 'song-head' },
        h('h2', {}, p.title),
        orderButtons(i, state.projects.length, (dir) => act({ action: 'move_project', id: p.id, dir }), 'project')),
      h('span', { class: 'faint small' }, songs.length ? `${songs.length} song${songs.length === 1 ? '' : 's'}` : 'No songs yet'),
      Object.keys(BOARDS).map((board) => {
        const c = sum(songs.map((s) => boardStats(s, board)));
        return h('div', { class: 'card-row' }, h('span', { class: 'label' }, BOARDS[board]), bar(c, board), fraction(c));
      }));
  }

  // ------------------------------------------------------------------ one project: its songs

  function renderProject(p) {
    const songs = songsOf(p);
    const add = addForm('New song title', 'Add song', async (title) => {
      const out = await act({ action: 'add_song', project_id: p.id, title });
      if (out && out.new_id) go(out.songs.find((s) => s.id === out.new_id), 'creative');
    });
    const n = songs.length;
    const list = n
      ? h('div', { class: 'songs' }, songs.map((s, i) => songCard(s, i, n)))
      : h('p', { class: 'empty muted' }, 'No songs yet. Add your first one above.');
    app.replaceChildren(
      header(),
      h('a', { class: 'back', href: '#' }, '← Projects'),
      h('div', { class: 'song-top' },
        editableTitle(p.title, (v) => act({ action: 'rename_project', id: p.id, title: v })),
        deleteLink('Delete project',
          `Delete “${p.title}”${n ? ` and its ${n} song${n === 1 ? '' : 's'}` : ''}?`,
          async () => { location.hash = ''; await act({ action: 'delete_project', id: p.id }); })),
      n ? totalsFor(songs) : null, add, list);
  }

  function songCard(s, i, n) {
    const creative = creativeStats(s);
    const parts = partsOf(s);
    const mix = count(s.blocks, 'mix');
    let creativeBody;
    if (s.sections.length && parts.length) {
      creativeBody = h('div', { class: 'chips' }, s.sections.map((x) => {
        const c = creativeStats(s, { section: x.id });
        const cls = !c.total || c.done === c.total ? 'done' : c.done ? 'part' : '';
        return h('span', { class: 'chip ' + cls, title: `${x.title}: ${c.done}/${c.total}` }, x.title);
      }));
    } else {
      creativeBody = h('span', { class: 'faint small' },
        !s.sections.length && !parts.length ? 'Nothing added yet' : !s.sections.length ? 'No structure yet' : 'No parts yet');
    }
    return h('div', { class: 'song card', role: 'link', tabindex: 0,
      onclick: () => go(s, 'creative'),
      onkeydown: (ev) => { if (ev.key === 'Enter') go(s, 'creative'); } },
      h('div', { class: 'song-head' },
        h('h2', {}, s.title),
        orderButtons(i, n, (dir) => act({ action: 'move_song', id: s.id, dir }), 'song')),
      h('div', { class: 'card-row' }, h('span', { class: 'label' }, 'Creative'), creativeBody, fraction(creative)),
      h('div', { class: 'card-row' },
        h('span', { class: 'label' }, 'Mix'),
        mix.total ? bar(mix, 'mix') : h('span', { class: 'faint small' }, 'Nothing added yet'),
        fraction(mix)));
  }

  // ------------------------------------------------------------------ song

  function renderSong(s, board) {
    const project = state.projects.find((p) => p.id === s.project_id);

    // move to another project
    const mover = state.projects.length > 1
      ? h('label', { class: 'mover faint small' }, 'Project ',
        h('select', {
          class: 'in select', 'aria-label': 'Move this song to another project',
          onchange: (ev) => act({ action: 'song_project', id: s.id, project_id: ev.target.value }),
        }, state.projects.map((p) => h('option', { value: p.id, selected: p.id === s.project_id }, p.title))))
      : null;

    const tabs = h('nav', { class: 'tabs' }, Object.keys(BOARDS).map((b) =>
      h('a', { class: 'tab ' + b + (b === board ? ' on' : ''), href: `#song=${s.id}&board=${b}` },
        BOARDS[b], ' ', fraction(boardStats(s, b)))));

    const body = board === 'creative' ? renderCreative(s) : renderMix(s);
    app.replaceChildren(
      header(),
      h('a', { class: 'back', href: `#project=${s.project_id}` }, `← ${project ? project.title : 'Songs'}`),
      h('div', { class: 'song-top' },
        editableTitle(s.title, (v) => act({ action: 'rename_song', id: s.id, title: v })),
        h('div', { class: 'song-actions' }, mover,
          deleteLink('Delete song', `Delete “${s.title}” and everything in it?`,
            async () => { location.hash = `project=${s.project_id}`; await act({ action: 'delete_song', id: s.id }); }))),
      tabs, ...body.filter(Boolean));
  }

  function renderMix(s) {
    const blocks = s.blocks.filter((b) => b.board === 'mix');
    const c = count(blocks, 'mix');
    return [
      mixAdder(s),
      blocks.length ? h('div', { class: 'board-progress' }, bar(c, 'mix'), fraction(c)) : null,
      blocks.length
        ? h('div', { class: 'grid mix' }, blocks.map((b, i) => renderBlock(b, i, blocks.length)))
        : h('p', { class: 'empty muted' }, 'Blank slate. Add anything the mix needs.'),
    ];
  }

  // ------------------------------------------------------------------ creative board

  function renderCreative(s) {
    const parts = partsOf(s);
    const c = creativeStats(s);
    let main;
    if (!s.sections.length || !parts.length) {
      main = h('p', { class: 'empty muted' }, !s.sections.length && !parts.length
        ? 'Start with the song structure, then add the parts.'
        : !s.sections.length ? 'Now add the song structure: Intro, Verse, Chorus…' : 'Now add the parts: Drums, Bass, Guitars…');
    } else {
      main = renderTable(s, parts);
    }
    if (state.panel && !panelTarget(s)) state.panel = null; // it was deleted
    return [
      presetRow('Structure', SECTION_PRESETS, (p) => act({ action: 'add_section', song_id: s.id, title: sectionName(s, p) }),
        (v) => act({ action: 'add_section', song_id: s.id, title: v }), 'Section name, e.g. Middle 8', null),
      presetRow('Parts', PRESETS, (p) => addBlock(s, 'creative', p),
        (v) => addBlock(s, 'creative', v), 'Part name, e.g. Keys, Lead vocal',
        new Set(parts.map((b) => b.title.toLowerCase()))),
      s.sections.length && parts.length ? h('div', { class: 'board-progress' }, bar(c, 'creative'), fraction(c)) : null,
      main,
      state.panel ? renderPanel(s) : null,
    ];
  }

  /** A row of one-click add buttons plus Other… (a name box). */
  function presetRow(label, presets, onPreset, onOther, placeholder, have) {
    const name = h('input', { class: 'in', placeholder, maxlength: 100 });
    const other = h('form', {
      class: 'other', hidden: true,
      onsubmit: async (ev) => {
        ev.preventDefault();
        const v = name.value.trim();
        if (!v) return name.focus();
        await onOther(v);
      },
    }, name, h('button', { class: 'btn primary small', type: 'submit' }, 'Add'));
    name.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') other.hidden = true; });
    return h('div', { class: 'adder' },
      h('div', { class: 'presets' },
        h('span', { class: 'preset-label' }, label),
        presets.map((p) => {
          const has = have && have.has(p.toLowerCase());
          return h('button', {
            class: 'preset' + (has ? ' has' : ''), type: 'button',
            title: has ? `${p} is already on this song, click to add another` : `Add ${p}`,
            onclick: () => onPreset(p),
          }, '+ ' + p);
        }),
        h('button', { class: 'preset', type: 'button', onclick: () => { other.hidden = false; name.value = ''; name.focus(); } }, '+ Other…')),
      other);
  }

  function openPanel(p) {
    state.panel = p;
    state.confirmDel = null;
    state.editingNote = null;
    render();
  }

  function isOpen(p) {
    const q = state.panel;
    return !!q && q.kind === p.kind && q.id === p.id && q.section === p.section && q.part === p.part;
  }

  function renderTable(s, parts) {
    const head = h('tr', {},
      h('th', { class: 'corner' }, 'Section'),
      parts.map((b) => {
        const c = creativeStats(s, { part: b.id });
        const open = { kind: 'part', id: b.id };
        return h('th', { class: 'part-head' + (isOpen(open) ? ' sel' : '') },
          h('div', { class: 'head-wrap' },
            h('button', { class: 'head-btn', type: 'button', title: 'Notes, rename, move or remove', onclick: () => openPanel(open) },
              h('span', { class: 'head-name' }, b.title),
              h('span', { class: 'head-meta' }, fraction(c), noteBadge(b.notes))),
            fillButton(s, c, { block_id: b.id }, b.title)));
      }));

    const rows = s.sections.map((x) => {
      const c = creativeStats(s, { section: x.id });
      const open = { kind: 'section', id: x.id };
      const complete = c.total > 0 && c.done === c.total;
      return h('tr', { class: complete ? 'complete' : '' },
        h('th', { class: 'sec-head' + (isOpen(open) ? ' sel' : '') },
          h('div', { class: 'head-wrap' },
            h('button', { class: 'head-btn', type: 'button', title: 'Notes, rename, move or remove', onclick: () => openPanel(open) },
              h('span', { class: 'head-name' }, x.title),
              h('span', { class: 'head-meta' }, fraction(c), noteBadge(x.notes))),
            fillButton(s, c, { section_id: x.id }, x.title))),
        parts.map((b) => renderCell(s, x, b)));
    });

    return h('div', { class: 'table-wrap' }, h('table', { class: 'parts-table' }, h('thead', {}, head), h('tbody', {}, rows)));
  }

  /** ✓ all for a row or column: ticks every cell that counts; when they're all ticked, clears them. */
  function fillButton(s, c, target, name) {
    if (!c.total) return null;
    const all = c.done === c.total;
    const st = all ? 'todo' : 'done';
    return h('button', {
      class: 'fill-btn' + (all ? ' all' : ''), type: 'button',
      title: all ? `Untick all of ${name}` : `Tick all of ${name} (skips cells not in a section)`,
      onclick: () => {
        // show it at once: every cell in this row/column that isn't marked not used
        const rows = target.section_id ? s.sections.filter((x) => x.id === target.section_id) : s.sections;
        const cols = target.block_id ? partsOf(s).filter((b) => b.id === target.block_id) : partsOf(s);
        for (const x of rows) {
          for (const b of cols) {
            const cell = cellOf(s, x.id, b.id);
            if (cell.state !== 'na') s.cells[cellKey(x.id, b.id)] = { ...cell, state: st };
          }
        }
        render();
        act({ action: 'fill_cells', state: st, ...target });
      },
    }, all ? '↺' : '✓ all');
  }

  function noteBadge(notes) {
    const open = notes.filter((n) => !n.done).length;
    if (!notes.length) return null;
    return h('span', { class: 'badge' + (open ? '' : ' clear'), title: `${open} open note${open === 1 ? '' : 's'} of ${notes.length}` }, open ? `✎ ${open}` : '✎');
  }

  const CELL_TITLE = { todo: 'To do: click to mark done', done: 'Done: click to undo', na: 'Not in this section: click to put it back' };

  function renderCell(s, x, b) {
    const cell = cellOf(s, x.id, b.id);
    const open = { kind: 'cell', section: x.id, part: b.id };
    const setState = (st) => {
      s.cells[cellKey(x.id, b.id)] = { ...cell, state: st }; // show it at once
      render();
      act({ action: 'set_cell', section_id: x.id, block_id: b.id, state: st });
    };
    return h('td', { class: 'cell ' + cell.state + (isOpen(open) ? ' sel' : '') },
      h('button', {
        class: 'cell-btn', type: 'button', title: `${x.title} · ${b.title}. ${CELL_TITLE[cell.state]}`,
        'aria-label': `${x.title} ${b.title}: ${cell.state}`,
        onclick: () => setState(cell.state === 'todo' ? 'done' : 'todo'),
      }, cell.state === 'done' ? h('span', { class: 'tick' }) : cell.state === 'na' ? '–' : null),
      cell.state === 'na' ? null : h('button', {
        class: 'cell-na', type: 'button', title: `${b.title} isn't in ${x.title}`,
        'aria-label': `Mark ${b.title} as not in ${x.title}`,
        onclick: () => setState('na'),
      }, '–'),
      h('button', {
        class: 'cell-more' + (cell.notes.length ? ' has' : ''), type: 'button',
        title: 'Notes, or mark as not in this section', onclick: () => openPanel(open),
      }, cell.notes.length ? String(cell.notes.filter((n) => !n.done).length || '✓') : '⋯'));
  }

  /** What the open panel is about, or null if it no longer exists. */
  function panelTarget(s) {
    const p = state.panel;
    if (!p) return null;
    if (p.kind === 'section') {
      const x = s.sections.find((y) => y.id === p.id);
      return x ? { x } : null;
    }
    if (p.kind === 'part') {
      const b = partsOf(s).find((y) => y.id === p.id);
      return b ? { b } : null;
    }
    const x = s.sections.find((y) => y.id === p.section);
    const b = partsOf(s).find((y) => y.id === p.part);
    return x && b ? { x, b } : null;
  }

  function renderPanel(s) {
    const p = state.panel;
    const t = panelTarget(s);
    const close = () => { state.panel = null; state.confirmDel = null; render(); };
    let kind;
    let title;
    let controls;
    let notes;
    let noteFor;

    if (p.kind === 'cell') {
      const cell = cellOf(s, t.x.id, t.b.id);
      kind = 'Section × part';
      title = h('h2', { class: 'panel-title' }, `${t.x.title} · ${t.b.title}`);
      const opt = (st, label) => h('button', {
        class: 'seg-btn' + (cell.state === st ? ' on' : ''), type: 'button', 'aria-pressed': String(cell.state === st),
        onclick: () => {
          s.cells[cellKey(t.x.id, t.b.id)] = { ...cell, state: st };
          render();
          act({ action: 'set_cell', section_id: t.x.id, block_id: t.b.id, state: st });
        },
      }, label);
      controls = h('div', { class: 'seg' }, opt('todo', 'To do'), opt('done', 'Done'), opt('na', 'Not in this section'));
      notes = cell.notes;
      noteFor = { block_id: t.b.id, section_id: t.x.id };
    } else {
      const isSection = p.kind === 'section';
      const item = isSection ? t.x : t.b;
      const list = isSection ? s.sections : partsOf(s);
      const i = list.indexOf(item);
      kind = isSection ? 'Section' : 'Part';
      const name = h('input', { class: 'in panel-name', value: item.title, maxlength: 100, 'aria-label': `${kind} name` });
      const rename = () => {
        const v = name.value.trim();
        if (v && v !== item.title) act({ action: isSection ? 'rename_section' : 'rename_block', id: item.id, title: v });
      };
      name.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); name.blur(); } });
      name.addEventListener('change', rename);
      title = name;
      const move = (dir) => () => act({ action: isSection ? 'move_section' : 'move_block', id: item.id, dir });
      const cellNotes = isSection
        ? partsOf(s).reduce((n, b) => n + cellOf(s, item.id, b.id).notes.length, 0)
        : s.sections.reduce((n, x) => n + cellOf(s, x.id, item.id).notes.length, 0);
      const what = [item.notes.length && `${item.notes.length} note${item.notes.length === 1 ? '' : 's'}`,
        cellNotes && `${cellNotes} cell note${cellNotes === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
      controls = state.confirmDel === `${p.kind}:${item.id}`
        ? h('div', { class: 'block-confirm panel-confirm' },
          h('span', {}, `Remove “${item.title}”${what ? ` and its ${what}` : ''}?`),
          h('button', {
            class: 'btn danger small', type: 'button',
            onclick: () => { state.panel = null; state.confirmDel = null; act({ action: isSection ? 'delete_section' : 'delete_block', id: item.id }); },
          }, 'Remove'),
          h('button', { class: 'link', type: 'button', onclick: () => { state.confirmDel = null; render(); } }, 'Cancel'))
        : h('div', { class: 'ed-actions' },
          h('button', { class: 'icon', type: 'button', title: isSection ? 'Move up' : 'Move left', disabled: i === 0, onclick: move(-1) }, isSection ? '↑' : '←'),
          h('button', { class: 'icon', type: 'button', title: isSection ? 'Move down' : 'Move right', disabled: i === list.length - 1, onclick: move(1) }, isSection ? '↓' : '→'),
          h('span', { class: 'grow' }),
          h('button', { class: 'link danger', type: 'button', onclick: () => { state.confirmDel = `${p.kind}:${item.id}`; render(); } }, `Remove ${kind.toLowerCase()}`));
      notes = item.notes;
      noteFor = isSection ? { section_id: item.id } : { block_id: item.id };
    }

    return h('aside', { class: 'panel', 'aria-label': kind },
      h('div', { class: 'panel-top' },
        h('span', { class: 'panel-kind' }, kind),
        h('button', { class: 'block-del', type: 'button', title: 'Close', onclick: close }, '×')),
      title,
      controls,
      h('h3', { class: 'panel-sub' }, 'Notes'),
      notes.length ? h('ul', { class: 'notes panel-notes' }, notes.map((n) => renderNote(n))) : null,
      noteAdder(noteFor, 'panel'));
  }

  /** "+ Add note" box; Enter adds and keeps the box focused for the next one. */
  function noteAdder(target, key) {
    const add = h('input', { class: 'note-add', placeholder: '+ Add note', maxlength: 1000, 'data-key': key });
    add.addEventListener('keydown', async (ev) => {
      if (ev.key === 'Escape') add.blur();
      if (ev.key !== 'Enter') return;
      ev.preventDefault();
      const v = add.value.trim();
      if (!v) return;
      add.value = '';
      focusAfter(`.note-add[data-key="${key}"]`);
      await act({ action: 'add_note', text: v, ...target });
    });
    return add;
  }

  async function addBlock(s, board, title, notes) {
    const out = await act({ action: 'add_block', song_id: s.id, board, title, notes: notes || '' });
    return !!out;
  }

  /** Mix: a name and optional notes, one per line. */
  function mixAdder(s) {
    const name = h('input', { class: 'in', placeholder: 'Add a block, e.g. Vocal harshness', maxlength: 100 });
    const notes = h('textarea', { class: 'in notes-in', rows: 2, placeholder: 'Notes, one per line (optional)' });
    notes.addEventListener('input', () => autosize(notes));
    const form = h('form', {
      class: 'adder mix-adder card',
      onsubmit: async (ev) => {
        ev.preventDefault();
        const v = name.value.trim();
        if (!v) return name.focus();
        if (await addBlock(s, 'mix', v, notes.value)) app.querySelector('.mix-adder .in')?.focus();
      },
    }, name, notes, h('div', { class: 'row-end' },
      h('span', { class: 'faint small hint' }, 'Each line becomes a note you can tick off'),
      h('button', { class: 'btn primary small', type: 'submit' }, 'Add block')));
    notes.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); form.requestSubmit(); }
    });
    return form;
  }

  function checkbox(done, title, onToggle, cls) {
    return h('button', {
      class: 'check' + (cls ? ' ' + cls : ''), type: 'button', role: 'checkbox', 'aria-checked': String(done), title,
      onclick: (ev) => { ev.stopPropagation(); onToggle(); },
    });
  }

  /** Focus this element (by selector) after the next redraw. */
  function focusAfter(sel) { state.focus = sel; }

  function renderBlock(b, i, n) {
    const nc = { done: b.notes.filter((x) => x.done).length, total: b.notes.length };
    const head = state.editing === b.id
      ? blockTitleEditor(b, i, n)
      : h('div', { class: 'block-head' },
        checkbox(b.done, b.done ? 'Mark not done' : 'Mark done', () => {
          b.done = !b.done; // show it at once; the server's answer redraws
          render();
          act({ action: 'toggle_block', id: b.id, done: b.done ? 1 : 0 });
        }),
        h('div', { class: 'title', title: 'Click to rename or move', onclick: () => { state.editing = b.id; state.editingNote = null; render(); } }, b.title),
        nc.total ? fraction(nc) : null,
        h('button', {
          class: 'block-del', type: 'button', title: 'Remove block',
          onclick: () => { state.confirmDel = b.id; render(); },
        }, '×'));
    const confirm = state.confirmDel === b.id
      ? h('div', { class: 'block-confirm' },
        h('span', {}, `Remove “${b.title}”${b.notes.length ? ` and its ${b.notes.length} note${b.notes.length === 1 ? '' : 's'}` : ''}?`),
        h('button', {
          class: 'btn danger small', type: 'button',
          onclick: () => { state.confirmDel = null; act({ action: 'delete_block', id: b.id }); },
        }, 'Remove'),
        h('button', { class: 'link', type: 'button', onclick: () => { state.confirmDel = null; render(); } }, 'Cancel'))
      : null;

    const add = noteAdder({ block_id: b.id }, 'block-' + b.id);

    return h('div', { class: 'block' + (b.done ? ' done' : '') + (confirm ? ' confirming' : ''), 'data-id': b.id },
      head,
      confirm,
      b.notes.length ? h('ul', { class: 'notes' }, b.notes.map((x) => renderNote(x))) : null,
      add);
  }

  function renderNote(x) {
    if (state.editingNote === x.id) {
      const inp = h('input', { class: 'in note-edit', value: x.text, maxlength: 1000 });
      let finished = false;
      const finish = async (save) => {
        if (finished) return;
        finished = true;
        state.editingNote = null;
        const v = inp.value.trim();
        if (!save || v === x.text) return render();
        if (!v) return act({ action: 'delete_note', id: x.id });
        await act({ action: 'edit_note', id: x.id, text: v });
      };
      inp.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
        if (ev.key === 'Escape') finish(false);
      });
      inp.addEventListener('blur', () => finish(true));
      requestAnimationFrame(() => { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); });
      return h('li', { class: 'note editing' }, inp);
    }
    return h('li', { class: 'note' + (x.done ? ' done' : '') },
      checkbox(x.done, x.done ? 'Mark not done' : 'Cross off', () => {
        x.done = !x.done;
        render();
        act({ action: 'toggle_note', id: x.id, done: x.done ? 1 : 0 });
      }, 'small'),
      h('span', { class: 'note-text', title: 'Click to edit', onclick: () => { state.editingNote = x.id; state.editing = null; render(); } }, x.text),
      h('button', { class: 'note-del', type: 'button', title: 'Delete note', onclick: () => act({ action: 'delete_note', id: x.id }) }, '×'));
  }

  function blockTitleEditor(b, i, n) {
    const name = h('input', { class: 'in', value: b.title, maxlength: 100 });
    const close = () => { state.editing = null; render(); };
    const save = async () => {
      const t = name.value.trim();
      if (!t) return name.focus();
      state.editing = null;
      if (t !== b.title) await act({ action: 'rename_block', id: b.id, title: t });
      else render();
    };
    const move = (dir) => () => act({ action: 'move_block', id: b.id, dir });
    name.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); save(); }
      if (ev.key === 'Escape') close();
    });
    requestAnimationFrame(() => { name.focus(); name.select(); });
    return h('div', { class: 'title-editor' }, name,
      h('div', { class: 'ed-actions' },
        h('button', { class: 'btn primary small', type: 'button', onclick: save }, 'Save'),
        h('button', { class: 'icon', type: 'button', title: 'Move earlier', disabled: i === 0, onclick: move(-1) }, '←'),
        h('button', { class: 'icon', type: 'button', title: 'Move later', disabled: i === n - 1, onclick: move(1) }, '→'),
        h('span', { class: 'grow' }),
        h('button', {
          class: 'link danger', type: 'button',
          onclick: () => { state.editing = null; act({ action: 'delete_block', id: b.id }); },
        }, b.notes.length ? `Delete (and ${b.notes.length} note${b.notes.length === 1 ? '' : 's'})` : 'Delete'),
        h('button', { class: 'link', type: 'button', onclick: close }, 'Cancel')));
  }

  function render() {
    if (state.csrf === null) return;
    const r = route();
    const y = window.scrollY;
    if (r.song) renderSong(r.song, r.board);
    else if (r.project) renderProject(r.project);
    else renderProjects();
    document.body.classList.toggle('panel-open', !!(r.song && r.board === 'creative' && state.panel));
    window.scrollTo(0, y);
    if (state.focus) {
      const el = app.querySelector(state.focus);
      state.focus = null;
      if (el) el.focus({ preventScroll: true });
    }
  }

  // ------------------------------------------------------------------ start

  async function load() {
    try {
      const s = await call('session.php');
      if (!s.user) return showLogin();
      if (!s.admin) return showLogin('This tracker is for the admin account only.');
      state.csrf = s.csrf;
      take(await call('progress.php'));
      render();
    } catch (e) {
      if (e.status === 401 || e.status === 403) return showLogin();
      app.replaceChildren(h('p', { class: 'err' }, e.message));
    }
  }

  window.addEventListener('hashchange', () => { state.editing = null; state.editingNote = null; state.confirmDel = null; state.panel = null; render(); window.scrollTo(0, 0); });
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !state.panel) return;
    if (ev.target.closest && ev.target.closest('input, textarea')) return; // let the box handle it first
    state.panel = null;
    state.confirmDel = null;
    render();
  });
  load();
})();
