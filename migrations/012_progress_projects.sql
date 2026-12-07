-- 012: projects (albums / EPs) in the progress tracker. Songs belong to a project; existing
-- songs go into one project per account, called Bedrock (rename it in the tracker).
CREATE TABLE IF NOT EXISTS progress_projects (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_id   INT UNSIGNED NOT NULL,
  title      VARCHAR(200) NOT NULL,
  position   INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_owner (owner_id, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE progress_songs ADD COLUMN project_id INT UNSIGNED NULL AFTER owner_id;

INSERT INTO progress_projects (owner_id, title)
  SELECT DISTINCT owner_id, 'Bedrock' FROM progress_songs;
UPDATE progress_songs s JOIN progress_projects p ON p.owner_id = s.owner_id SET s.project_id = p.id;

ALTER TABLE progress_songs
  MODIFY project_id INT UNSIGNED NOT NULL,
  ADD KEY idx_project (project_id, position);
