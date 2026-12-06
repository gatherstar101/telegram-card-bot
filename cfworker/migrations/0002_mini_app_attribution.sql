CREATE TABLE gs_mini_app_attribution (
  ref TEXT PRIMARY KEY NOT NULL,
  bot_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX ix_gs_mini_app_expiry ON gs_mini_app_attribution(expires_at);
