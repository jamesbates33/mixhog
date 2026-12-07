-- 004: user accounts (multi-user beta, PLAN.md phase 1)
-- Run in phpMyAdmin BEFORE uploading the phase 1 PHP files.
-- After running it, visit /api/setup.php once to turn the admin passcode into your admin account.

CREATE TABLE IF NOT EXISTS users (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  email              VARCHAR(254) NOT NULL,                  -- stored lower-case
  password_hash      VARCHAR(255) NOT NULL,
  role               ENUM('admin','tester') NOT NULL DEFAULT 'tester',
  email_confirmed_at DATETIME NULL,                          -- NULL = can't log in yet
  storage_limit      BIGINT UNSIGNED NULL,                   -- bytes; NULL = unlimited (admin)
  disabled           TINYINT(1) NOT NULL DEFAULT 0,          -- disabled: may log in only to delete tracks / the account
  session_epoch      INT UNSIGNED NOT NULL DEFAULT 1,        -- bumped on password change: logs out every other session
  beta_code_id       INT UNSIGNED NULL,
  created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_login_at      DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_email (email)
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

-- Rate limiting now covers signups and emails too, per IP and per account
ALTER TABLE login_attempts
  ADD COLUMN kind  VARCHAR(16)  NOT NULL DEFAULT 'login' AFTER ip,
  ADD COLUMN email VARCHAR(254) NULL AFTER kind,
  ADD KEY idx_kind_email (kind, email, attempted_at);
