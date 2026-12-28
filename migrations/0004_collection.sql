-- Saaj's own song collection: playlists and channels to read, a fast word index, and the collector's notes.
CREATE TABLE crawl (id TEXT PRIMARY KEY, page TEXT NOT NULL DEFAULT '', pages INTEGER NOT NULL DEFAULT 0, turn INTEGER NOT NULL);
CREATE INDEX crawl_turn ON crawl(turn);
CREATE TABLE notes (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Only people's own files have an owner, so the index need not hold every other song.
DROP INDEX tracks_owner;
CREATE INDEX tracks_owner ON tracks(owner) WHERE owner IS NOT NULL;
CREATE VIRTUAL TABLE song_index USING fts5(title, artist, tags, content='tracks', content_rowid='rowid', tokenize="unicode61 remove_diacritics 2 categories 'L* N* M* Co'");
CREATE TRIGGER song_added AFTER INSERT ON tracks WHEN new.owner IS NULL BEGIN INSERT INTO song_index(rowid,title,artist,tags) VALUES (new.rowid,new.title,new.artist,new.tags); END;
CREATE TRIGGER song_removed AFTER DELETE ON tracks WHEN old.owner IS NULL BEGIN INSERT INTO song_index(song_index,rowid,title,artist,tags) VALUES ('delete',old.rowid,old.title,old.artist,old.tags); END;
CREATE TRIGGER song_changed AFTER UPDATE OF title,artist,tags ON tracks WHEN new.owner IS NULL AND (old.title<>new.title OR old.artist<>new.artist OR old.tags<>new.tags) BEGIN INSERT INTO song_index(song_index,rowid,title,artist,tags) VALUES ('delete',old.rowid,old.title,old.artist,old.tags); INSERT INTO song_index(rowid,title,artist,tags) VALUES (new.rowid,new.title,new.artist,new.tags); END;
INSERT INTO song_index(rowid,title,artist,tags) SELECT rowid,title,artist,tags FROM tracks WHERE owner IS NULL;
INSERT OR IGNORE INTO crawl (id,turn) SELECT DISTINCT 'UU'||substr(artist_id,3),4000 FROM tracks WHERE source='yt' AND artist_id LIKE 'UC%';
INSERT OR IGNORE INTO crawl (id,turn) VALUES ('chart:IN',1000),('chart:US',1000),('chart:GB',1000),('chart:PK',1000),('chart:BD',1000),('chart:NP',1000),('chart:CA',1000),('chart:AU',1000),('chart:BR',1000),('chart:MX',1000),('chart:KR',1000),('chart:JP',1000),('chart:FR',1000),('chart:DE',1000),('chart:ES',1000),('chart:TR',1000),('chart:NG',1000),('chart:ID',1000),('chart:AE',1000);
