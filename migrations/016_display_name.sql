-- 016: a display name per account, shown in the app instead of the email (screen sharing, videos).
ALTER TABLE users ADD COLUMN display_name VARCHAR(40) NULL AFTER email;
