-- Separate settings edits from message activity while keeping snapshots ordered.
ALTER TABLE workspace ADD COLUMN edited INTEGER NOT NULL DEFAULT 0;
UPDATE workspace SET edited=revision;
ALTER TABLE chats ADD COLUMN modified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN policy INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version=4;
