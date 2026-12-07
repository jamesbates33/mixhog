-- 006: publishing (PLAN.md phase 4)
-- Owners request publishing; the admin approves. Published projects are listed on mix.jambi.co.uk.
ALTER TABLE projects
  ADD COLUMN publish_requested_at DATETIME NULL AFTER visibility,
  ADD COLUMN published_at         DATETIME NULL AFTER publish_requested_at,
  ADD KEY idx_published (visibility, published_at);
