CREATE VIRTUAL TABLE memory_fts USING fts5(
  words,
  bigrams,
  unigrams,
  topic_terms,
  content='search_docs',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER search_docs_ai
AFTER INSERT ON search_docs
BEGIN
  INSERT INTO memory_fts(
    rowid, words, bigrams, unigrams, topic_terms
  ) VALUES (
    new.rowid, new.words, new.bigrams,
    new.unigrams, new.topic_terms
  );
END;

CREATE TRIGGER search_docs_ad
AFTER DELETE ON search_docs
BEGIN
  INSERT INTO memory_fts(
    memory_fts, rowid, words, bigrams, unigrams, topic_terms
  ) VALUES (
    'delete', old.rowid, old.words, old.bigrams,
    old.unigrams, old.topic_terms
  );
END;

CREATE TRIGGER search_docs_au
AFTER UPDATE ON search_docs
BEGIN
  INSERT INTO memory_fts(
    memory_fts, rowid, words, bigrams, unigrams, topic_terms
  ) VALUES (
    'delete', old.rowid, old.words, old.bigrams,
    old.unigrams, old.topic_terms
  );

  INSERT INTO memory_fts(
    rowid, words, bigrams, unigrams, topic_terms
  ) VALUES (
    new.rowid, new.words, new.bigrams,
    new.unigrams, new.topic_terms
  );
END;
