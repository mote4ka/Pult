-- Synthetic data matching the four tables of the stage 0 prototype.
CREATE TABLE profiles(id TEXT PRIMARY KEY,provider TEXT,name TEXT,builtin INTEGER,enabled INTEGER);
CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,note TEXT,revision INTEGER);
CREATE TABLE turns(id INTEGER PRIMARY KEY,project TEXT,profile TEXT,identity TEXT,text TEXT,context TEXT,answer TEXT,state TEXT,error TEXT,created INTEGER);
CREATE TABLE sessions(project TEXT,profile TEXT,identity TEXT,session TEXT,seen INTEGER);
INSERT INTO profiles VALUES('a','codex','Студия',1,1),('b','claude','Личный',0,0);
INSERT INTO projects VALUES('atlas','Atlas','Правила тестового проекта',2),('forma','Forma','',0);
INSERT INTO turns VALUES
  (2,'atlas','a','test-a','Где мы остановились?','Проверить фильтры','На проверке пустого пула.','done','',1735126500000),
  (5,'atlas','b','test-b','Что дальше?','','Проверить','pending','',1735126530000);
INSERT INTO sessions VALUES('atlas','a','test-a','test-session-a',2);
