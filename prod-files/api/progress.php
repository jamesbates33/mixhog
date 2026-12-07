<?php
// Personal progress tracker (/progress), admin only. Every call returns the whole tracker.
//
// Projects (albums / EPs) hold songs. A song has two boards:
//   creative  sections (Intro, Verse 1, ...) are rows and the song's creative blocks are the
//             part columns (Drums, Bass, ...). Each section x part cell is done, not used ('na')
//             or still to do (no row in progress_cells).
//   mix       blocks with a tick (things to fix).
// Notes are checklists. A note belongs to a block (part / mix block), a section, or a cell
// (block_id and section_id both set).
//
//   GET                                          -> {projects: [...], songs: [...]}
//   POST action=add_project     title                     -> also new_id
//        action=rename_project  id, title
//        action=delete_project  id                        (and all its songs)
//        action=move_project    id, dir (-1 | 1)
//        action=add_song        project_id, title         -> also new_id
//        action=rename_song     id, title
//        action=delete_song     id
//        action=move_song       id, dir (-1 | 1)          within its project
//        action=song_project    id, project_id            move a song to another project
//        action=add_block       song_id, board, title [, notes: one per line]
//        action=rename_block    id, title
//        action=toggle_block    id, done (0 | 1)
//        action=delete_block    id
//        action=move_block      id, dir (-1 | 1)    within its song's board
//        action=add_section     song_id, title
//        action=rename_section  id, title
//        action=delete_section  id
//        action=move_section    id, dir (-1 | 1)
//        action=set_cell        section_id, block_id, state (todo | done | na)
//        action=fill_cells      section_id or block_id, state (done | todo): a whole row or column;
//                               cells marked na stay as they are
//        action=add_note        text, block_id and/or section_id
//        action=edit_note       id, text
//        action=toggle_note     id, done (0 | 1)
//        action=delete_note     id
require __DIR__ . '/_bootstrap.php';

const PROGRESS_BOARDS = ['creative', 'mix'];

if (plugin_token_ok()) {
    fail('Not available to the plugin link', 403);
}
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
require_admin($method !== 'GET');
$uid = (int)current_user()['id'];
$pdo = db();

function progress_state(int $uid): array
{
    $pdo = db();
    $q = function (string $sql) use ($pdo, $uid): array {
        $stmt = $pdo->prepare($sql);
        $stmt->execute([$uid]);
        return $stmt->fetchAll();
    };
    $projects = array_map(fn ($p) => ['id' => (int)$p['id'], 'title' => $p['title']],
        $q('SELECT id, title FROM progress_projects WHERE owner_id = ? ORDER BY position, id'));
    $songs = [];
    foreach ($q('SELECT id, project_id, title FROM progress_songs WHERE owner_id = ? ORDER BY position, id') as $s) {
        $songs[(int)$s['id']] = ['id' => (int)$s['id'], 'project_id' => (int)$s['project_id'], 'title' => $s['title'],
                                 'sections' => [], 'blocks' => [], 'cells' => []];
    }
    if (!$songs) {
        return ['projects' => $projects, 'songs' => []];
    }

    // notes, grouped by what they belong to
    $blockNotes = $sectionNotes = $cellNotes = [];
    foreach ($q('SELECT n.id, n.block_id, n.section_id, n.text, n.done_at FROM progress_notes n
                 LEFT JOIN progress_blocks b ON b.id = n.block_id
                 LEFT JOIN progress_sections x ON x.id = n.section_id
                 JOIN progress_songs s ON s.id = COALESCE(b.song_id, x.song_id)
                 WHERE s.owner_id = ? ORDER BY n.position, n.id') as $n) {
        $note = ['id' => (int)$n['id'], 'text' => $n['text'], 'done' => $n['done_at'] !== null];
        $b = $n['block_id'] === null ? 0 : (int)$n['block_id'];
        $x = $n['section_id'] === null ? 0 : (int)$n['section_id'];
        if ($b && $x) {
            $cellNotes["$x:$b"][] = $note;
        } elseif ($b) {
            $blockNotes[$b][] = $note;
        } else {
            $sectionNotes[$x][] = $note;
        }
    }

    foreach ($q('SELECT b.id, b.song_id, b.board, b.title, b.done_at FROM progress_blocks b
                 JOIN progress_songs s ON s.id = b.song_id
                 WHERE s.owner_id = ? ORDER BY b.position, b.id') as $b) {
        $songs[(int)$b['song_id']]['blocks'][] = [
            'id' => (int)$b['id'], 'board' => $b['board'], 'title' => $b['title'],
            'done' => $b['done_at'] !== null, 'notes' => $blockNotes[(int)$b['id']] ?? [],
        ];
    }
    $sectionSong = [];
    foreach ($q('SELECT x.id, x.song_id, x.title FROM progress_sections x
                 JOIN progress_songs s ON s.id = x.song_id
                 WHERE s.owner_id = ? ORDER BY x.position, x.id') as $x) {
        $sectionSong[(int)$x['id']] = (int)$x['song_id'];
        $songs[(int)$x['song_id']]['sections'][] = [
            'id' => (int)$x['id'], 'title' => $x['title'], 'notes' => $sectionNotes[(int)$x['id']] ?? [],
        ];
    }
    // cells: keyed "section:block"; only cells with a state or notes are listed
    foreach ($q('SELECT c.section_id, c.block_id, c.state FROM progress_cells c
                 JOIN progress_sections x ON x.id = c.section_id
                 JOIN progress_songs s ON s.id = x.song_id
                 WHERE s.owner_id = ?') as $c) {
        $songs[$sectionSong[(int)$c['section_id']]]['cells'][$c['section_id'] . ':' . $c['block_id']] = ['state' => $c['state'], 'notes' => []];
    }
    foreach ($cellNotes as $key => $notes) {
        $songId = $sectionSong[(int)explode(':', $key)[0]] ?? 0;
        if (!$songId) {
            continue;
        }
        $songs[$songId]['cells'][$key] ??= ['state' => 'todo', 'notes' => []];
        $songs[$songId]['cells'][$key]['notes'] = $notes;
    }
    foreach ($songs as &$s) {
        $s['cells'] = (object)$s['cells']; // {} not [] when empty
    }
    unset($s);
    return ['projects' => $projects, 'songs' => array_values($songs)];
}

function own_project(int $uid, int $id): array
{
    $stmt = db()->prepare('SELECT * FROM progress_projects WHERE id = ? AND owner_id = ?');
    $stmt->execute([$id, $uid]);
    return $stmt->fetch() ?: fail('Project not found', 404);
}

/** Deletes a song and everything in it. */
function delete_song(int $id): void
{
    $pdo = db();
    $pdo->prepare('DELETE n FROM progress_notes n JOIN progress_blocks b ON b.id = n.block_id WHERE b.song_id = ?')->execute([$id]);
    $pdo->prepare('DELETE n FROM progress_notes n JOIN progress_sections x ON x.id = n.section_id WHERE x.song_id = ?')->execute([$id]);
    $pdo->prepare('DELETE c FROM progress_cells c JOIN progress_sections x ON x.id = c.section_id WHERE x.song_id = ?')->execute([$id]);
    $pdo->prepare('DELETE FROM progress_sections WHERE song_id = ?')->execute([$id]);
    $pdo->prepare('DELETE FROM progress_blocks WHERE song_id = ?')->execute([$id]);
    $pdo->prepare('DELETE FROM progress_songs WHERE id = ?')->execute([$id]);
}

function own_song(int $uid, int $id): array
{
    $stmt = db()->prepare('SELECT * FROM progress_songs WHERE id = ? AND owner_id = ?');
    $stmt->execute([$id, $uid]);
    return $stmt->fetch() ?: fail('Song not found', 404);
}

function own_block(int $uid, int $id): array
{
    $stmt = db()->prepare('SELECT b.* FROM progress_blocks b JOIN progress_songs s ON s.id = b.song_id
                           WHERE b.id = ? AND s.owner_id = ?');
    $stmt->execute([$id, $uid]);
    return $stmt->fetch() ?: fail('Block not found', 404);
}

function own_section(int $uid, int $id): array
{
    $stmt = db()->prepare('SELECT x.* FROM progress_sections x JOIN progress_songs s ON s.id = x.song_id
                           WHERE x.id = ? AND s.owner_id = ?');
    $stmt->execute([$id, $uid]);
    return $stmt->fetch() ?: fail('Section not found', 404);
}

function own_note(int $uid, int $id): array
{
    $stmt = db()->prepare('SELECT n.* FROM progress_notes n
                           LEFT JOIN progress_blocks b ON b.id = n.block_id
                           LEFT JOIN progress_sections x ON x.id = n.section_id
                           JOIN progress_songs s ON s.id = COALESCE(b.song_id, x.song_id)
                           WHERE n.id = ? AND s.owner_id = ?');
    $stmt->execute([$id, $uid]);
    return $stmt->fetch() ?: fail('Note not found', 404);
}

/** A cell = a section and a creative block of the same song. */
function own_cell(int $uid, int $sectionId, int $blockId): void
{
    $x = own_section($uid, $sectionId);
    $b = own_block($uid, $blockId);
    if ((int)$x['song_id'] !== (int)$b['song_id'] || $b['board'] !== 'creative') {
        fail('That part is not on this song', 400);
    }
}

function short_title($value, string $what): string
{
    $t = trim(preg_replace('/\s+/u', ' ', (string)$value) ?? '');
    if ($t === '') {
        fail("Give the $what a name");
    }
    if (mb_strlen($t) > 100) {
        fail("Keep the $what name under 100 characters");
    }
    return $t;
}

function note_text($value): string
{
    $t = trim(preg_replace('/\s+/u', ' ', (string)$value) ?? '');
    if ($t === '') {
        fail('Write the note first');
    }
    if (mb_strlen($t) > 1000) {
        fail('Keep each note under 1000 characters');
    }
    return $t;
}

function add_note(?int $blockId, ?int $sectionId, string $text): void
{
    $stmt = db()->prepare('SELECT COALESCE(MAX(position), -1) + 1 FROM progress_notes WHERE block_id <=> ? AND section_id <=> ?');
    $stmt->execute([$blockId, $sectionId]);
    db()->prepare('INSERT INTO progress_notes (block_id, section_id, text, position) VALUES (?, ?, ?, ?)')
        ->execute([$blockId, $sectionId, $text, (int)$stmt->fetchColumn()]);
}

/** Next position at the end of a list. */
function next_pos(string $table, string $where, array $args): int
{
    $stmt = db()->prepare("SELECT COALESCE(MAX(position), -1) + 1 FROM $table WHERE $where");
    $stmt->execute($args);
    return (int)$stmt->fetchColumn();
}

/** Swaps an item with its neighbour in an ordered list of ids, then rewrites positions. */
function move_in(string $table, string $where, array $args, int $id, int $dir): void
{
    $stmt = db()->prepare("SELECT id FROM $table WHERE $where ORDER BY position, id");
    $stmt->execute($args);
    $ids = array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN));
    $i = array_search($id, $ids, true);
    $j = $i + ($dir < 0 ? -1 : 1);
    if ($i === false || $j < 0 || $j >= count($ids)) {
        return;
    }
    [$ids[$i], $ids[$j]] = [$ids[$j], $ids[$i]];
    $stmt = db()->prepare("UPDATE $table SET position = ? WHERE id = ?");
    foreach ($ids as $pos => $rid) {
        $stmt->execute([$pos, $rid]);
    }
}

if ($method === 'GET') {
    json_out(progress_state($uid));
}
require_method('POST');

$action = (string)($_POST['action'] ?? '');
$id = (int)($_POST['id'] ?? 0);
$dir = (int)($_POST['dir'] ?? 0);
$done = (string)($_POST['done'] ?? '') === '1';

switch ($action) {
    // ------------------------------------------------------------------ projects
    case 'add_project':
        $title = clean_title($_POST['title'] ?? '');
        $pdo->prepare('INSERT INTO progress_projects (owner_id, title, position) VALUES (?, ?, ?)')
            ->execute([$uid, $title, next_pos('progress_projects', 'owner_id = ?', [$uid])]);
        $newId = (int)$pdo->lastInsertId();
        $out = progress_state($uid);
        $out['new_id'] = $newId;
        json_out($out);

    case 'rename_project':
        own_project($uid, $id);
        $pdo->prepare('UPDATE progress_projects SET title = ? WHERE id = ?')->execute([clean_title($_POST['title'] ?? ''), $id]);
        break;

    case 'delete_project':
        own_project($uid, $id);
        $stmt = $pdo->prepare('SELECT id FROM progress_songs WHERE project_id = ?');
        $stmt->execute([$id]);
        foreach ($stmt->fetchAll(PDO::FETCH_COLUMN) as $songId) {
            delete_song((int)$songId);
        }
        $pdo->prepare('DELETE FROM progress_projects WHERE id = ?')->execute([$id]);
        break;

    case 'move_project':
        own_project($uid, $id);
        move_in('progress_projects', 'owner_id = ?', [$uid], $id, $dir);
        break;

    // ------------------------------------------------------------------ songs
    case 'add_song':
        $projectId = (int)($_POST['project_id'] ?? 0);
        own_project($uid, $projectId);
        $title = clean_title($_POST['title'] ?? '');
        $pdo->prepare('INSERT INTO progress_songs (owner_id, project_id, title, position) VALUES (?, ?, ?, ?)')
            ->execute([$uid, $projectId, $title, next_pos('progress_songs', 'project_id = ?', [$projectId])]);
        $newId = (int)$pdo->lastInsertId();
        $out = progress_state($uid);
        $out['new_id'] = $newId;
        json_out($out);

    case 'rename_song':
        own_song($uid, $id);
        $pdo->prepare('UPDATE progress_songs SET title = ? WHERE id = ?')->execute([clean_title($_POST['title'] ?? ''), $id]);
        break;

    case 'delete_song':
        own_song($uid, $id);
        delete_song($id);
        break;

    case 'move_song':
        $song = own_song($uid, $id);
        move_in('progress_songs', 'project_id = ?', [(int)$song['project_id']], $id, $dir);
        break;

    case 'song_project':
        $song = own_song($uid, $id);
        $projectId = (int)($_POST['project_id'] ?? 0);
        own_project($uid, $projectId);
        if ($projectId !== (int)$song['project_id']) { // to the end of the other project
            $pdo->prepare('UPDATE progress_songs SET project_id = ?, position = ? WHERE id = ?')
                ->execute([$projectId, next_pos('progress_songs', 'project_id = ?', [$projectId]), $id]);
        }
        break;

    // ------------------------------------------------------------------ blocks (parts / mix blocks)
    case 'add_block':
        $songId = (int)($_POST['song_id'] ?? 0);
        own_song($uid, $songId);
        $board = (string)($_POST['board'] ?? '');
        if (!in_array($board, PROGRESS_BOARDS, true)) {
            fail('Unknown board');
        }
        $title = short_title($_POST['title'] ?? '', 'block');
        $lines = array_values(array_filter(array_map('trim', preg_split('/\r\n?|\n/', (string)($_POST['notes'] ?? ''))), 'strlen'));
        if (count($lines) > 100) {
            fail('Add up to 100 notes at once');
        }
        $lines = array_map('note_text', $lines);
        $pdo->prepare('INSERT INTO progress_blocks (song_id, board, title, position) VALUES (?, ?, ?, ?)')
            ->execute([$songId, $board, $title, next_pos('progress_blocks', 'song_id = ? AND board = ?', [$songId, $board])]);
        $blockId = (int)$pdo->lastInsertId();
        foreach ($lines as $line) {
            add_note($blockId, null, $line);
        }
        break;

    case 'rename_block':
        own_block($uid, $id);
        $pdo->prepare('UPDATE progress_blocks SET title = ? WHERE id = ?')->execute([short_title($_POST['title'] ?? '', 'block'), $id]);
        break;

    case 'toggle_block':
        own_block($uid, $id);
        $pdo->prepare('UPDATE progress_blocks SET done_at = ' . ($done ? 'COALESCE(done_at, NOW())' : 'NULL') . ' WHERE id = ?')->execute([$id]);
        break;

    case 'delete_block':
        own_block($uid, $id);
        $pdo->prepare('DELETE FROM progress_notes WHERE block_id = ?')->execute([$id]); // its notes and its cells' notes
        $pdo->prepare('DELETE FROM progress_cells WHERE block_id = ?')->execute([$id]);
        $pdo->prepare('DELETE FROM progress_blocks WHERE id = ?')->execute([$id]);
        break;

    case 'move_block':
        $b = own_block($uid, $id);
        move_in('progress_blocks', 'song_id = ? AND board = ?', [(int)$b['song_id'], $b['board']], $id, $dir);
        break;

    // ------------------------------------------------------------------ sections
    case 'add_section':
        $songId = (int)($_POST['song_id'] ?? 0);
        own_song($uid, $songId);
        $pdo->prepare('INSERT INTO progress_sections (song_id, title, position) VALUES (?, ?, ?)')
            ->execute([$songId, short_title($_POST['title'] ?? '', 'section'), next_pos('progress_sections', 'song_id = ?', [$songId])]);
        break;

    case 'rename_section':
        own_section($uid, $id);
        $pdo->prepare('UPDATE progress_sections SET title = ? WHERE id = ?')->execute([short_title($_POST['title'] ?? '', 'section'), $id]);
        break;

    case 'delete_section':
        own_section($uid, $id);
        $pdo->prepare('DELETE FROM progress_notes WHERE section_id = ?')->execute([$id]); // its notes and its cells' notes
        $pdo->prepare('DELETE FROM progress_cells WHERE section_id = ?')->execute([$id]);
        $pdo->prepare('DELETE FROM progress_sections WHERE id = ?')->execute([$id]);
        break;

    case 'move_section':
        $x = own_section($uid, $id);
        move_in('progress_sections', 'song_id = ?', [(int)$x['song_id']], $id, $dir);
        break;

    case 'set_cell':
        $sectionId = (int)($_POST['section_id'] ?? 0);
        $blockId = (int)($_POST['block_id'] ?? 0);
        own_cell($uid, $sectionId, $blockId);
        $state = (string)($_POST['state'] ?? '');
        if ($state === 'todo') {
            $pdo->prepare('DELETE FROM progress_cells WHERE section_id = ? AND block_id = ?')->execute([$sectionId, $blockId]);
        } elseif ($state === 'done' || $state === 'na') {
            $pdo->prepare('INSERT INTO progress_cells (section_id, block_id, state) VALUES (?, ?, ?)
                           ON DUPLICATE KEY UPDATE state = VALUES(state), updated_at = NOW()')
                ->execute([$sectionId, $blockId, $state]);
        } else {
            fail('Unknown cell state');
        }
        break;

    case 'fill_cells':
        $state = (string)($_POST['state'] ?? '');
        if ($state !== 'done' && $state !== 'todo') {
            fail('Unknown cell state');
        }
        $blockId = (int)($_POST['block_id'] ?? 0);
        $sectionId = (int)($_POST['section_id'] ?? 0);
        if ($blockId) { // a part's column: every section of its song
            $b = own_block($uid, $blockId);
            if ($b['board'] !== 'creative') {
                fail('That is not a part');
            }
            $cells = $pdo->prepare('SELECT id AS section_id, ? AS block_id FROM progress_sections WHERE song_id = ?');
            $cells->execute([$blockId, (int)$b['song_id']]);
        } elseif ($sectionId) { // a section's row: every part of its song
            $x = own_section($uid, $sectionId);
            $cells = $pdo->prepare("SELECT ? AS section_id, id AS block_id FROM progress_blocks WHERE song_id = ? AND board = 'creative'");
            $cells->execute([$sectionId, (int)$x['song_id']]);
        } else {
            fail('Pick a section or a part');
        }
        $set = $state === 'done'
            ? $pdo->prepare("INSERT INTO progress_cells (section_id, block_id, state) VALUES (?, ?, 'done')
                             ON DUPLICATE KEY UPDATE updated_at = IF(state = 'na', updated_at, NOW()), state = IF(state = 'na', 'na', 'done')")
            : $pdo->prepare("DELETE FROM progress_cells WHERE section_id = ? AND block_id = ? AND state = 'done'");
        foreach ($cells->fetchAll() as $c) {
            $set->execute([(int)$c['section_id'], (int)$c['block_id']]);
        }
        break;

    // ------------------------------------------------------------------ notes
    case 'add_note':
        $blockId = (int)($_POST['block_id'] ?? 0) ?: null;
        $sectionId = (int)($_POST['section_id'] ?? 0) ?: null;
        if ($blockId && $sectionId) {
            own_cell($uid, $sectionId, $blockId);
        } elseif ($blockId) {
            own_block($uid, $blockId);
        } elseif ($sectionId) {
            own_section($uid, $sectionId);
        } else {
            fail('Add the note to a block, section or cell');
        }
        add_note($blockId, $sectionId, note_text($_POST['text'] ?? ''));
        break;

    case 'edit_note':
        own_note($uid, $id);
        $pdo->prepare('UPDATE progress_notes SET text = ? WHERE id = ?')->execute([note_text($_POST['text'] ?? ''), $id]);
        break;

    case 'toggle_note':
        own_note($uid, $id);
        $pdo->prepare('UPDATE progress_notes SET done_at = ' . ($done ? 'COALESCE(done_at, NOW())' : 'NULL') . ' WHERE id = ?')->execute([$id]);
        break;

    case 'delete_note':
        own_note($uid, $id);
        $pdo->prepare('DELETE FROM progress_notes WHERE id = ?')->execute([$id]);
        break;

    default:
        fail('Unknown action');
}
json_out(progress_state($uid));
