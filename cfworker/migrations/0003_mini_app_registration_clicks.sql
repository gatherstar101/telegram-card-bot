CREATE TABLE gs_mini_app_registration_clicks (
  click_id TEXT PRIMARY KEY NOT NULL,
  tgid TEXT NOT NULL,
  campaign_id TEXT,
  clicked_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_gs_mini_app_registration_clicks_time ON gs_mini_app_registration_clicks(clicked_at);
