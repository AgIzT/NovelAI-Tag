-- 常规静态词条。day 是北京时间自然日的连续日序，只有发生过操作才建行。
CREATE TABLE card_daily (
  day INTEGER NOT NULL,
  book TEXT NOT NULL CHECK (length(book) BETWEEN 1 AND 32),
  entry TEXT NOT NULL CHECK (length(entry) BETWEEN 1 AND 64),
  copies INTEGER NOT NULL CHECK (copies >= 0),
  adds INTEGER NOT NULL CHECK (adds >= 0),
  PRIMARY KEY (day, book, entry),
  CHECK (copies + adds > 0)
) WITHOUT ROWID;

-- 全站共用一个分钟桶，不按访客分桶。
CREATE TABLE card_window (
  minute INTEGER PRIMARY KEY,
  batches INTEGER NOT NULL CHECK (batches > 0),
  actions INTEGER NOT NULL CHECK (actions > 0)
);
