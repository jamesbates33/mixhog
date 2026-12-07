-- Jambi - Bedrock : database schema (MySQL 5.7+ / MariaDB 10.3+)
-- Create the database first (or use one your host gives you), then run this file in it.

-- Projects (migration 005): each account owns LPs/EPs; tracks belong to a project
CREATE TABLE IF NOT EXISTS projects (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_id        INT UNSIGNED NOT NULL,
  title           VARCHAR(150) NOT NULL,
  artist          VARCHAR(100) NOT NULL DEFAULT '',
  kind            ENUM('lp','ep') NOT NULL DEFAULT 'lp',
  storage       ENUM('device','cloud') NOT NULL DEFAULT 'cloud',  -- device = audio in the owner's browser (015)
  cover           VARCHAR(255) NOT NULL DEFAULT '',            -- file in /uploads/cover
  allow_downloads TINYINT(1) NOT NULL DEFAULT 0,
  release_mode    TINYINT(1) NOT NULL DEFAULT 0,
  eq_detail       TINYINT UNSIGNED NOT NULL DEFAULT 3,
  visibility      ENUM('private','requested','published') NOT NULL DEFAULT 'private',
  publish_requested_at DATETIME NULL,
  published_at    DATETIME NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_owner (owner_id),
  KEY idx_published (visibility, published_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tracks (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  project_id    INT UNSIGNED NOT NULL,
  position      INT UNSIGNED NOT NULL DEFAULT 0,        -- running order (1 = first)
  title         VARCHAR(200) NOT NULL,                  -- "Song Title" (shown as "1. Jambi - Song Title")
  filename      VARCHAR(255) NOT NULL,                  -- stored file name ('' = the audio is in the owner's browser, free plan)
  original_name VARCHAR(255) NOT NULL,                  -- name of the file you uploaded
  file_size     INT UNSIGNED NOT NULL DEFAULT 0,        -- bytes
  duration_sec  DECIMAL(8,2) NULL,                      -- seconds
  version       INT UNSIGNED NOT NULL DEFAULT 1,        -- bumps on every overwrite (cache-busting)
  bounce        INT UNSIGNED NULL,                      -- trailing number of the uploaded file name (admin only)
  lyrics        MEDIUMTEXT NULL,                        -- optional lyrics shown on the public player
  waveform      TEXT NULL,                              -- JSON array of ~1000 peak values (0-255) for the seek bar
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_position (position),
  KEY idx_project (project_id, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Reference tracks (per account, private, stored outside the public uploads folder)
CREATE TABLE IF NOT EXISTS reference_tracks (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_id      INT UNSIGNED NOT NULL,
  title         VARCHAR(200) NOT NULL,
  filename      VARCHAR(255) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  file_size     INT UNSIGNED NOT NULL DEFAULT 0,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Saved full-track analyses, one per track version (for version compare + album view)
CREATE TABLE IF NOT EXISTS analyses (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  track_id   INT UNSIGNED NOT NULL,
  version    INT UNSIGNED NOT NULL,
  summary    MEDIUMTEXT   NOT NULL,
  created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_track_version (track_id, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Simple key/value site settings (featured_project); album settings live in projects, plugin links in users
CREATE TABLE IF NOT EXISTS settings (
  name  VARCHAR(64) NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- Rate limiting: failed logins, signups, emails (per IP and per account)
CREATE TABLE IF NOT EXISTS login_attempts (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  ip           VARCHAR(45) NOT NULL,
  kind         VARCHAR(16) NOT NULL DEFAULT 'login',
  email        VARCHAR(254) NULL,
  attempted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_ip_time (ip, attempted_at),
  KEY idx_time (attempted_at),
  KEY idx_kind_email (kind, email, attempted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Accounts (migration 004)
CREATE TABLE IF NOT EXISTS users (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  email              VARCHAR(254) NOT NULL,                  -- stored lower-case
  display_name       VARCHAR(40) NULL,                       -- the username (016/017): shown instead of the email, can log in
  password_hash      VARCHAR(255) NOT NULL,
  role               ENUM('admin','tester') NOT NULL DEFAULT 'tester',
  plan               VARCHAR(16) NOT NULL DEFAULT 'beta',      -- free = audio stays in the browser (014); beta = on the server
  email_confirmed_at DATETIME NULL,                          -- NULL = can't log in yet
  terms_accepted_at  DATETIME NULL,                          -- when they agreed to the terms + privacy policy
  storage_limit      BIGINT UNSIGNED NULL,                   -- bytes; NULL = unlimited (admin)
  disabled           TINYINT(1) NOT NULL DEFAULT 0,          -- disabled: may log in only to delete tracks / the account
  session_epoch      INT UNSIGNED NOT NULL DEFAULT 1,        -- bumped on password change: logs out every other session
  beta_code_id       INT UNSIGNED NULL,
  last_project_id    INT UNSIGNED NULL,
  plugin_token_hash    CHAR(64) NULL,                        -- this account's plugin link (SHA-256 only)
  plugin_token_created DATETIME NULL,
  created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_login_at      DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_email (email),
  UNIQUE KEY uq_display_name (display_name),
  UNIQUE KEY uq_plugin_token (plugin_token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One code per beta tester; single use
CREATE TABLE IF NOT EXISTS beta_codes (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code       VARCHAR(32)  NOT NULL,
  note       VARCHAR(200) NOT NULL DEFAULT '',               -- who it's for
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NULL,
  used_by    INT UNSIGNED NULL,
  used_at    DATETIME NULL,
  revoked_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Email confirmation and password reset links. Only the SHA-256 of the token is stored.
CREATE TABLE IF NOT EXISTS email_tokens (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id    INT UNSIGNED NOT NULL,
  purpose    ENUM('confirm','reset') NOT NULL,
  token_hash CHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at    DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_token (token_hash),
  KEY idx_user (user_id, purpose)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- Personal progress tracker (/progress, migration 009)
CREATE TABLE IF NOT EXISTS progress_projects (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_id   INT UNSIGNED NOT NULL,
  title      VARCHAR(200) NOT NULL,
  position   INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_owner (owner_id, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS progress_songs (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_id   INT UNSIGNED NOT NULL,
  project_id INT UNSIGNED NOT NULL,                          -- progress_projects (migration 012)
  title      VARCHAR(200) NOT NULL,
  position   INT NOT NULL DEFAULT 0,                         -- within its project
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_owner (owner_id, position),
  KEY idx_project (project_id, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS progress_blocks (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  song_id    INT UNSIGNED NOT NULL,
  board      ENUM('creative','mix') NOT NULL,
  title      VARCHAR(100) NOT NULL,                          -- e.g. Drums, Lead vocal, Low end
  done_at    DATETIME NULL,                                  -- NULL = still to do
  position   INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_song (song_id, board, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Checklist items inside a progress block (migration 010)
CREATE TABLE IF NOT EXISTS progress_notes (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  block_id   INT UNSIGNED NULL,                              -- block notes; with section_id = a cell's notes
  section_id INT UNSIGNED NULL,                              -- section notes (migration 011)
  text       VARCHAR(1000) NOT NULL,
  done_at    DATETIME NULL,                                  -- NULL = still to do
  position   INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_block (block_id, position),
  KEY idx_section (section_id, position)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Song structure on the Creative board: sections x parts (migration 011)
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

-- Anonymous usage counter (013): daily counts, today's salted hashes, grouped script errors
CREATE TABLE IF NOT EXISTS usage_daily (
  day     DATE NOT NULL,
  event   VARCHAR(32) NOT NULL,
  count   INT UNSIGNED NOT NULL DEFAULT 0,
  uniques INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- today's visitors per event (event '*' = all pings, for the rate limit); cleared every day
CREATE TABLE IF NOT EXISTS usage_seen (
  day   DATE NOT NULL,
  event VARCHAR(32) NOT NULL,
  hash  BINARY(16) NOT NULL,
  hits  INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event, hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- script errors, grouped by message (no URLs, file names or quoted text: see api/ping.php)
CREATE TABLE IF NOT EXISTS usage_errors (
  day     DATE NOT NULL,
  message VARCHAR(200) NOT NULL,
  count   INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (day, message)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
