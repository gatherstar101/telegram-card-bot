CREATE TABLE gs_mini_app_start_recipients (
  chat_id TEXT PRIMARY KEY NOT NULL,
  first_started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
