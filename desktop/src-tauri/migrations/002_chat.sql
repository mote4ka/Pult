-- Never activate archived stage-0 sessions. Only successful native turns bind a session.
CREATE TABLE chat_sessions (
    project TEXT NOT NULL REFERENCES projects(id),
    profile TEXT NOT NULL REFERENCES profiles(id),
    identity TEXT NOT NULL,
    session TEXT NOT NULL,
    seen INTEGER NOT NULL REFERENCES turns(id),
    PRIMARY KEY(project, profile, identity)
);
CREATE TABLE profile_logins (
    profile TEXT PRIMARY KEY NOT NULL REFERENCES profiles(id),
    identity TEXT NOT NULL
);
CREATE TABLE operations (
    id TEXT PRIMARY KEY NOT NULL,
    turn_id INTEGER NOT NULL UNIQUE REFERENCES turns(id)
);
PRAGMA user_version=2;
