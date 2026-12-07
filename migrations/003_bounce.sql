-- 003: bounce number per track (the trailing number in the uploaded file name,
-- e.g. "1. Jambi - Song Title 7.mp3" -> bounce 7). Shown to the admin while not in release mode.
-- Run once in phpMyAdmin (SQL tab).
ALTER TABLE tracks ADD COLUMN bounce INT UNSIGNED NULL AFTER version;
