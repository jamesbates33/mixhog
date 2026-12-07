-- 015: where a project's audio is kept, per project (2026-12-07).
-- device = in the owner's browser (tracks.filename = ''), cloud = on the server.
-- Free accounts only make device projects; accounts given cloud storage choose per project and
-- can move a project either way (admin.php cloud_track + set_storage).
ALTER TABLE projects ADD COLUMN storage ENUM('device','cloud') NOT NULL DEFAULT 'cloud' AFTER kind;
UPDATE projects p JOIN users u ON u.id = p.owner_id SET p.storage = 'device' WHERE u.plan = 'free';
