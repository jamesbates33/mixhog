-- 005: projects (PLAN.md phase 2)
-- Each account owns projects (LP or EP). Tracks belong to a project; references belong to the
-- account. The album settings (artist, title, cover, downloads, release mode, analyser detail)
-- move from `settings` into the admin's first project, "Bedrock".
-- Needs 004 and an admin account (created at /api/setup.php). Back up first: it also deletes
-- saved analyses older than each track's previous bounce.

CREATE TABLE IF NOT EXISTS projects (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_id        INT UNSIGNED NOT NULL,
  title           VARCHAR(150) NOT NULL,
  artist          VARCHAR(100) NOT NULL DEFAULT '',
  kind            ENUM('lp','ep') NOT NULL DEFAULT 'lp',
  cover           VARCHAR(255) NOT NULL DEFAULT '',            -- file in /uploads/cover
  allow_downloads TINYINT(1) NOT NULL DEFAULT 0,
  release_mode    TINYINT(1) NOT NULL DEFAULT 0,
  eq_detail       TINYINT UNSIGNED NOT NULL DEFAULT 3,
  visibility      ENUM('private','requested','published') NOT NULL DEFAULT 'private',
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE tracks ADD COLUMN project_id INT UNSIGNED NULL AFTER id, ADD KEY idx_project (project_id, position);
ALTER TABLE reference_tracks ADD COLUMN owner_id INT UNSIGNED NULL AFTER id, ADD KEY idx_owner (owner_id);
ALTER TABLE users ADD COLUMN last_project_id INT UNSIGNED NULL AFTER beta_code_id;

-- Bedrock: the admin's first project, from the old album settings
INSERT INTO projects (owner_id, title, artist, cover, allow_downloads, release_mode, eq_detail)
SELECT u.id,
       COALESCE((SELECT value FROM settings WHERE name = 'album_title'), 'Bedrock'),
       COALESCE((SELECT value FROM settings WHERE name = 'artist'), 'Jambi'),
       COALESCE((SELECT value FROM settings WHERE name = 'cover'), ''),
       COALESCE((SELECT value FROM settings WHERE name = 'allow_downloads'), '0') = '1',
       COALESCE((SELECT value FROM settings WHERE name = 'release_mode'), '0') = '1',
       COALESCE((SELECT value FROM settings WHERE name = 'eq_detail'), '3')
FROM users u WHERE u.role = 'admin' ORDER BY u.id LIMIT 1;

SET @bedrock = (SELECT MIN(id) FROM projects);
SET @admin = (SELECT owner_id FROM projects WHERE id = @bedrock);

UPDATE tracks SET project_id = @bedrock;
UPDATE reference_tracks SET owner_id = @admin;
UPDATE users SET last_project_id = @bedrock WHERE id = @admin;
-- jambi.co.uk shows this project
INSERT INTO settings (name, value) SELECT 'featured_project', @bedrock FROM DUAL WHERE @bedrock IS NOT NULL
  ON DUPLICATE KEY UPDATE value = VALUES(value);
DELETE FROM settings WHERE name IN ('artist', 'album_title', 'cover', 'allow_downloads', 'release_mode', 'eq_detail');

ALTER TABLE tracks MODIFY project_id INT UNSIGNED NOT NULL;
ALTER TABLE reference_tracks MODIFY owner_id INT UNSIGNED NOT NULL;

-- Bounce retention: keep the analyses of the current and the previous bounce, delete older ones
DELETE FROM analyses WHERE id IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY track_id ORDER BY version DESC) AS rn FROM analyses
  ) ranked WHERE rn > 2
);
