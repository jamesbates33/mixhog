-- 008: record when an account agreed to the terms and privacy policy (PLAN.md phase 7)
ALTER TABLE users ADD COLUMN terms_accepted_at DATETIME NULL AFTER email_confirmed_at;
