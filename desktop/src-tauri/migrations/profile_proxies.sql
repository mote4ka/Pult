-- Device-local routes are kept across restores for surviving profile IDs.
CREATE TABLE IF NOT EXISTS profile_proxies (
    profile TEXT PRIMARY KEY NOT NULL,
    endpoint TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    protected BLOB
);
