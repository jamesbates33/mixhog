-- 007: per-user plugin links (PLAN.md phase 5)
-- Each account has its own read-only plugin link token (only its SHA-256 is stored). The old
-- site-wide token moves to the admin account, so an already-linked plugin keeps working.
ALTER TABLE users
  ADD COLUMN plugin_token_hash    CHAR(64) NULL AFTER last_project_id,
  ADD COLUMN plugin_token_created DATETIME NULL AFTER plugin_token_hash,
  ADD UNIQUE KEY uq_plugin_token (plugin_token_hash);

UPDATE users u
  JOIN settings s ON s.name = 'plugin_token' AND s.value <> ''
  SET u.plugin_token_hash = s.value,
      u.plugin_token_created = COALESCE(STR_TO_DATE((SELECT value FROM settings WHERE name = 'plugin_token_created'), '%Y-%m-%d %H:%i'), NOW())
  WHERE u.id = (SELECT id FROM (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1) a);

DELETE FROM settings WHERE name IN ('plugin_token', 'plugin_token_created');
