-- Each account's key for the downloads a device encrypts (design/database.md §6).

-- 32 random bytes, made by the account's first request for it and never changed
ALTER TABLE users ADD COLUMN download_key BLOB;
