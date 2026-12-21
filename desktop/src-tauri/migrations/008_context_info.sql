CREATE TABLE turn_context_info (
    turn INTEGER PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
    session_hash TEXT NOT NULL,
    info TEXT NOT NULL
);
PRAGMA user_version=8;
