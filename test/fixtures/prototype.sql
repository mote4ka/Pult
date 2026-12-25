-- Schema from Pult 5022227. All values below are synthetic.

PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=3000;
CREATE TABLE IF NOT EXISTS profiles(
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, name TEXT NOT NULL, builtin INTEGER DEFAULT 0, enabled INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, name TEXT NOT NULL, note TEXT DEFAULT '', revision INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS turns(
  id INTEGER PRIMARY KEY, project TEXT REFERENCES projects, profile TEXT REFERENCES profiles, identity TEXT,
  text TEXT, context TEXT, answer TEXT DEFAULT '', state TEXT DEFAULT 'pending', error TEXT DEFAULT '', created INTEGER
);
CREATE INDEX IF NOT EXISTS history ON turns(project,id);
CREATE TABLE IF NOT EXISTS sessions(
  project TEXT REFERENCES projects, profile TEXT REFERENCES profiles, identity TEXT, session TEXT, seen INTEGER,
  PRIMARY KEY(project,profile,identity)
);
INSERT OR IGNORE INTO profiles(id,provider,name,builtin) VALUES('codex','codex','Codex',1),('claude','claude','Claude Code',1);
INSERT OR IGNORE INTO projects(id,name) VALUES('first','Мой проект');

INSERT INTO profiles(id,provider,name,enabled) VALUES('00000000-0000-4000-8000-000000000001','codex','Рабочий',0);
UPDATE projects SET name='Atlas', note='Проверить сборку', revision=3 WHERE id='first';
INSERT INTO projects VALUES('forma','Forma','Контрольная заметка',1);
INSERT INTO turns(id,project,profile,identity,text,context,answer,state,error,created) VALUES
  (1,'first','codex','test-a','Начало','','Готово','done','',1000),
  (2,'first','claude','test-b','Дальше','Фрагмент','Часть','stopped','Остановлено',2000),
  (3,'forma','codex','test-a','Проверка','','','failed','Ошибка',3000),
  (4,'first','codex','test-a','Прерывание','','Текст','pending','',4000);
INSERT INTO sessions VALUES('first','codex','test-a','test-session-a',1);
