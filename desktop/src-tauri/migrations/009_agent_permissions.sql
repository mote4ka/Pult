-- Device-only grants are deliberately excluded from restore.
CREATE TABLE agent_defaults (
    id INTEGER PRIMARY KEY CHECK(id=1),
    rules TEXT NOT NULL
);
CREATE TABLE agent_projects (
    project TEXT PRIMARY KEY NOT NULL REFERENCES project_files(project) ON DELETE CASCADE,
    rules TEXT NOT NULL
);
PRAGMA user_version=9;
