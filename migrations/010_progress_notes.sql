-- 010: progress tracker blocks get a checklist of notes (each one ticked off on its own),
-- replacing the single free-text notes field. Existing notes become the first item.
CREATE TABLE IF NOT EXISTS progress_notes (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  block_id   INT UNSIGNED NOT NULL,
  text       VARCHAR(1000) NOT NULL,
  done_at    DATETIME NULL,                                  -- NULL = still to do
  position   INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_block (block_id, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO progress_notes (block_id, text, position)
  SELECT id, LEFT(notes, 1000), 0 FROM progress_blocks WHERE notes IS NOT NULL AND notes <> '';

ALTER TABLE progress_blocks DROP COLUMN notes;
