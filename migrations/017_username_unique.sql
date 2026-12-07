-- 017: the display name (016) becomes the username: unique (case-insensitive, by the collation), and
-- usable to log in. The column keeps its name, display_name. NULLs (no username) don't clash.
ALTER TABLE users ADD UNIQUE KEY uq_display_name (display_name);
