-- 009: personal progress tracker (/progress, admin only). Songs with blocks on two boards:
-- creative (parts to record) and mix (things to fix). Each block: a name, optional notes, done or not.
-- Separate from projects/tracks on purpose.
CREATE TABLE IF NOT EXISTS progress_songs (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_id   INT UNSIGNED NOT NULL,
  title      VARCHAR(200) NOT NULL,
  position   INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_owner (owner_id, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS progress_blocks (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  song_id    INT UNSIGNED NOT NULL,
  board      ENUM('creative','mix') NOT NULL,
  title      VARCHAR(100) NOT NULL,                          -- e.g. Drums, Lead vocal, Low end
  notes      TEXT NULL,                                      -- optional
  done_at    DATETIME NULL,                                  -- NULL = still to do
  position   INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_song (song_id, board, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
