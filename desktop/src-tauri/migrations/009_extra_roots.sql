-- Additive, device-only grants. Existing v9 workers can finish an active turn.
CREATE TABLE IF NOT EXISTS project_extra_roots (
    project TEXT NOT NULL REFERENCES project_files(project) ON DELETE CASCADE,
    slot INTEGER NOT NULL CHECK(slot >= 2),
    root TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    PRIMARY KEY(project, slot),
    UNIQUE(project, fingerprint)
);
