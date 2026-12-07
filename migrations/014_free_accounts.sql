-- 014: free accounts (2026-12-05). Anyone can sign up without a beta code and gets plan 'free':
-- projects, track details and analyses are kept on the server (so the plugin link works), but the
-- audio stays in that browser (tracks.filename / reference_tracks.filename = '' and storage_limit 0).
-- Beta testers and the admin keep plan 'beta' (audio on the server, as before).
ALTER TABLE users ADD COLUMN plan VARCHAR(16) NOT NULL DEFAULT 'beta' AFTER role;
