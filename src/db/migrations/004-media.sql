CREATE TABLE IF NOT EXISTS sticker_media (
 original TEXT PRIMARY KEY REFERENCES stickers(id), short_id TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('available','missing','duplicate','rejected','remote')),
 path TEXT, sha TEXT, bytes INTEGER, mime TEXT
) STRICT;
