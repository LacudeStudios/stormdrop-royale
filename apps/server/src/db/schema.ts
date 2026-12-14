/** The whole schema, idempotent (run at every start). */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS accounts (
  id          TEXT PRIMARY KEY,
  username    TEXT NOT NULL,
  username_lc TEXT NOT NULL UNIQUE,
  -- NULL for guest accounts (no password yet).
  pass_hash   TEXT,
  xp          INTEGER NOT NULL DEFAULT 0,
  season_xp   INTEGER NOT NULL DEFAULT 0,
  bolts       INTEGER NOT NULL DEFAULT 0,
  skin        TEXT NOT NULL DEFAULT '',
  emote       TEXT NOT NULL DEFAULT 'emote_dance',
  wrap        TEXT NOT NULL DEFAULT 'wrap_default',
  matches     INTEGER NOT NULL DEFAULT 0,
  wins        INTEGER NOT NULL DEFAULT 0,
  eliminations INTEGER NOT NULL DEFAULT 0,
  damage      INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account_id);

CREATE TABLE IF NOT EXISTS owned (
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  item_id     TEXT NOT NULL,
  source      TEXT NOT NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, item_id)
);

-- Every change to an account's Bolts, with the reason (audit trail).
CREATE TABLE IF NOT EXISTS ledger (
  id          BIGSERIAL PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  delta       INTEGER NOT NULL,
  reason      TEXT NOT NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS redeemed (
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  code_id     TEXT NOT NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, code_id)
);

CREATE TABLE IF NOT EXISTS match_history (
  id          BIGSERIAL PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  match_id    TEXT NOT NULL,
  mode        TEXT NOT NULL,
  placement   INTEGER NOT NULL,
  teams       INTEGER NOT NULL,
  eliminations INTEGER NOT NULL,
  damage      INTEGER NOT NULL,
  survived    INTEGER NOT NULL,
  xp          INTEGER NOT NULL,
  bolts       INTEGER NOT NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, match_id)
);
CREATE INDEX IF NOT EXISTS match_history_account ON match_history(account_id, at DESC);

CREATE TABLE IF NOT EXISTS challenge_progress (
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day         INTEGER NOT NULL,
  challenge   TEXT NOT NULL,
  progress    INTEGER NOT NULL DEFAULT 0,
  done        BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (account_id, day, challenge)
);

-- One row per direction; two people are friends when both rows exist.
CREATE TABLE IF NOT EXISTS friends (
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  friend_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, friend_id)
);
`;
