-- 013: anonymous usage counter (api/ping.php, Stats in the admin tab). Daily counts only.
-- No IPs are stored: uniques use a hash of IP + user agent with a salt that changes every day
-- (settings.usage_salt); usage_seen only ever holds today's hashes.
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
