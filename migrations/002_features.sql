-- Jambi - Bedrock: migration 002 (saved analyses, waveforms, lyrics, cover, release mode)
-- Run once in phpMyAdmin (SQL tab) on the existing database.

ALTER TABLE tracks
  ADD COLUMN lyrics   MEDIUMTEXT NULL AFTER version,
  ADD COLUMN waveform TEXT       NULL AFTER lyrics;

CREATE TABLE IF NOT EXISTS analyses (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  track_id   INT UNSIGNED NOT NULL,
  version    INT UNSIGNED NOT NULL,
  summary    MEDIUMTEXT   NOT NULL,                 -- JSON: loudness, peaks, bands, resonances
  created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_track_version (track_id, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO settings (name, value) VALUES
  ('release_mode', '0'),
  ('cover',        '');
