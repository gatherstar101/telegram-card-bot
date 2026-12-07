ALTER TABLE gs_mini_app_registration_clicks
ADD COLUMN open_mode TEXT NOT NULL DEFAULT 'tma' CHECK (open_mode IN ('tma', 'browser'));
