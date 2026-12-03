# Health

Personal Whoop-style health app: a static PWA backed by Supabase (project `health-app`).

- **No build step.** Plain HTML/CSS/JS modules; libraries load from jsDelivr.
- **Data:** Supabase tables `daily_metrics`, `workouts`, `habit_log`, `entries`, `settings`, all row-level-secured to the owner. The first account to sign up becomes the owner; later sign-ups are refused by a database trigger.
- **History:** Settings › Import Whoop history reads the Whoop export (.zip or CSVs) on the device and upserts it. No health data is stored in this repo.
- **Install on iPhone:** open the site in Safari › Share › Add to Home Screen.

Phase 1 screens: Home, Health, Trends, History, Settings, Log sheet.
Garmin: edge function `garmin-sync` (key in Supabase secret GARMIN_API_KEY) syncs 7 days on open; raw responses kept in `garmin_raw`.
Next: Claude coach, BP estimate (after 30 cuff readings), labs, food photos, challenge, Sunday report.
