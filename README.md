# PicFinder

Free picture search for school work. Pictures come from Pixabay and Openverse (Creative Commons). Optional accounts to save collections; guests can use everything. No tracking.

## Run on Render
1. Put this folder in a NEW GitHub repo (not the Sturch repo).
2. Render > New > Web Service > pick the repo.
3. Build command: `pip install -r requirements.txt`
4. Start command: `gunicorn app:app --workers 1 --threads 8 --timeout 60`
   (one worker on purpose: the 24-hour cache and the 90-searches-a-minute limit live in memory.)
5. Environment: `PIXABAY_API_KEY` = your key (Render > Environment only. Never in code or chat).
   Optional: `SITE_NAME`.
6. Open `/health`. It should say `"search_ready": true`.

## Pixabay rules this site follows
- 24-hour cache, at most 90 API calls a minute (their limit is 100).
- Search shows Pixabay thumbnails temporarily; pictures on the picture page, collections, editor and downloads are downloaded to this server and served from it.
- Every page credits Pixabay; every picture shows the photographer with a link back.
- SafeSearch always on.
- Full-resolution files need Pixabay's "full API access" approval. Without it, Large is up to 1280px.

## Files
- `app.py` server, `templates/index.html`, `static/app.js`, `static/app.css`.

## Accounts (optional, Supabase)
1. Supabase > SQL Editor > paste `supabase_setup.sql` > Run (safe to run twice).
2. Render > Environment: `SUPABASE_URL`, `SUPABASE_ANON_KEY` (the public anon key only), `SECRET_KEY` (use Render's Generate button).
3. Supabase > Authentication > Sign In / Providers > Email: decide on "Confirm email" (see notes below).
4. `/health` should show `"accounts": true` and `"session_secret": true`.
Without these, accounts are off and the site works for guests only.

## Pages
- `/` start page (landing) with the picture count and Sign in / Continue as guest. `/app` is the search app.
- Picture count: Openverse live from its API; Pixabay's published total (includes videos and music), set with `PIXABAY_ASSET_COUNT`.
