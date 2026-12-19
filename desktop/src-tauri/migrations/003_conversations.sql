ALTER TABLE workspace ADD COLUMN last_model TEXT;
ALTER TABLE workspace ADD COLUMN last_effort TEXT;
CREATE TABLE chats (
    id TEXT PRIMARY KEY NOT NULL,
    project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
    archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
    updated INTEGER NOT NULL DEFAULT 0,
    model TEXT,
    effort TEXT
);
CREATE INDEX chats_project ON chats(project, updated);
-- Keep the former project ID as its initial chat ID to preserve every resume cursor.
INSERT INTO chats(id,project,title,updated)
    SELECT p.id,p.id,
      coalesce((SELECT substr(trim(text),1,60) FROM turns WHERE project=p.id ORDER BY id LIMIT 1),''),
      coalesce((SELECT max(created) FROM turns WHERE project=p.id),0)
    FROM projects p;
ALTER TABLE turns ADD COLUMN chat TEXT REFERENCES chats(id);
ALTER TABLE turns ADD COLUMN model TEXT;
ALTER TABLE turns ADD COLUMN effort TEXT;
UPDATE turns SET chat=project;
CREATE INDEX chat_history ON turns(chat,id);
ALTER TABLE chat_sessions RENAME TO project_sessions;
CREATE TABLE chat_sessions (
    chat TEXT NOT NULL REFERENCES chats(id),
    profile TEXT NOT NULL REFERENCES profiles(id),
    identity TEXT NOT NULL,
    session TEXT NOT NULL,
    seen INTEGER NOT NULL REFERENCES turns(id),
    PRIMARY KEY(chat,profile,identity)
);
INSERT INTO chat_sessions SELECT project,profile,identity,session,seen FROM project_sessions;
DROP TABLE project_sessions;
PRAGMA user_version=3;
