CREATE TABLE chat_folders (
    id TEXT PRIMARY KEY NOT NULL,
    project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL
);
CREATE TABLE chat_locations (
    chat TEXT PRIMARY KEY NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    folder TEXT NOT NULL REFERENCES chat_folders(id) ON DELETE CASCADE
);
CREATE TABLE project_files (
    project TEXT PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    root TEXT NOT NULL,
    fingerprint TEXT NOT NULL
);
CREATE TABLE turn_details (
    turn INTEGER PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
    elapsed INTEGER NOT NULL,
    tokens INTEGER,
    steps TEXT NOT NULL
);
PRAGMA user_version=6;
