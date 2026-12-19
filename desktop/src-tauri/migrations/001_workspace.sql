CREATE TABLE workspace (
    id INTEGER PRIMARY KEY CHECK(id=1),
    revision INTEGER NOT NULL,
    imported INTEGER NOT NULL CHECK(imported IN (0,1))
);
INSERT INTO workspace VALUES (1,0,0);
CREATE TABLE profiles (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    provider TEXT NOT NULL CHECK(provider IN ('codex','claude')),
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    event_kind TEXT CHECK(event_kind IN ('renewal','end')),
    event_date TEXT,
    CHECK((event_kind IS NULL) = (event_date IS NULL))
);
CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    restricted INTEGER NOT NULL DEFAULT 0 CHECK(restricted IN (0,1)),
    pinned TEXT REFERENCES profiles(id)
);
CREATE TABLE access (
    project TEXT NOT NULL REFERENCES projects(id),
    profile TEXT NOT NULL REFERENCES profiles(id),
    PRIMARY KEY(project, profile)
);
CREATE TABLE turns (
    id INTEGER PRIMARY KEY,
    project TEXT NOT NULL REFERENCES projects(id),
    profile TEXT NOT NULL REFERENCES profiles(id),
    identity TEXT NOT NULL,
    text TEXT NOT NULL,
    context TEXT NOT NULL,
    answer TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('done','failed','stopped')),
    error TEXT NOT NULL,
    created INTEGER NOT NULL
);
CREATE INDEX project_history ON turns(project, id);

-- Legacy IDs stay dormant until a future adapter can verify the login.
CREATE TABLE archived_sessions (
    project TEXT NOT NULL REFERENCES projects(id),
    profile TEXT NOT NULL REFERENCES profiles(id),
    identity TEXT NOT NULL,
    session TEXT NOT NULL,
    seen INTEGER NOT NULL REFERENCES turns(id),
    PRIMARY KEY(project,profile,identity)
);

INSERT INTO projects(id,name) VALUES ('first','Мой проект');
INSERT INTO profiles(id,name,provider,enabled) VALUES
    ('codex','Codex','codex',1),
    ('claude','Claude Code','claude',1);
PRAGMA user_version=1;
