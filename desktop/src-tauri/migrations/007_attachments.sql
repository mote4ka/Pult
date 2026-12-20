CREATE TABLE turn_attachments (
    turn INTEGER PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
    previews TEXT NOT NULL
);
PRAGMA user_version=7;
