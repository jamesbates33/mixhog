-- 011: song structure for the progress tracker's Creative board. Sections (Intro, Verse 1, ...)
-- are rows, the song's creative blocks are the part columns, and each section x part cell is
-- ticked done or marked not used. Notes can now hang off a block (part / mix block), a section,
-- or a cell (both ids set). Existing creative blocks and their notes become parts as they are.
ALTER TABLE progress_notes
  MODIFY block_id INT UNSIGNED NULL,
  ADD COLUMN section_id INT UNSIGNED NULL AFTER block_id,
  ADD KEY idx_section (section_id, position);

CREATE TABLE IF NOT EXISTS progress_sections (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  song_id    INT UNSIGNED NOT NULL,
  title      VARCHAR(100) NOT NULL,                          -- Intro, Verse 1, Chorus 1, ...
  position   INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_song (song_id, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- No row = still to do
CREATE TABLE IF NOT EXISTS progress_cells (
  section_id INT UNSIGNED NOT NULL,
  block_id   INT UNSIGNED NOT NULL,                          -- a creative block (part)
  state      ENUM('done','na') NOT NULL,                     -- na = this part isn't in this section
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (section_id, block_id),
  KEY idx_block (block_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
