-- Songs from someone's own devices. Only their details are stored, and only their owner can see them.
ALTER TABLE tracks ADD COLUMN owner TEXT;
CREATE INDEX tracks_owner ON tracks(owner);
