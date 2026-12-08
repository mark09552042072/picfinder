# PicFinder

**Find it. Credit it. Use it.**
A free picture search site for school work. It searches two libraries at once, shows who made each picture and under what license, and copies a ready-made credit line in one tap.

> A school project (SIP). It is not run by, or endorsed by, Pixabay or Openverse.

**Live site:** https://YOUR-PICFINDER-URL.onrender.com  *(replace with your Render link)*

## What it does

- **Two sources in one site**
  - **Pixabay** photos, illustrations and vectors (free API).
  - **Creative Commons** pictures from [Openverse](https://openverse.org) (museums, Wikimedia, Flickr and more), each with its own license.
- **Credit in one tap:** copy a credit line or an APA-style reference. Each Creative Commons picture explains its license in plain words (credit required, no changes, no commercial use, share-alike).
- **Edit in the browser:** crop, add text, apply filters, resize, and save as PNG or JPG. Nothing is uploaded; editing happens on the device. Pictures with a "no changes" (ND) license cannot be edited.
- **Collections:** save pictures into named collections (up to 20 collections, 30 pictures each).
- **Guest mode or account:** everything works without signing in (collections stay in the browser). With an optional account, collections are saved to the account and follow you to any device.
- **Picture count:** the start page and home page show an approximate number of pictures that can be searched across both sources.
- **Safe by default:** Pixabay SafeSearch is always on and Openverse's mature-content filter is on.
- **Mobile first, light mode only,** with a start page (`/`) and the app (`/app`).

## How it is built

| Part | Technology |
|---|---|
| Server | Python, Flask, Gunicorn |
| Front end | Plain HTML, CSS and JavaScript (no framework), hash-based pages |
| Accounts and saved collections | Supabase (Auth + Postgres with row level security) |
| Hosting | Render (free web service) |
| Font | Poppins (self-hosted, SIL Open Font License) |

The browser never talks to Pixabay, Openverse or Supabase directly. Everything goes through this server, so API keys and login tokens never reach the browser's JavaScript.

## Following each source's rules

**Pixabay**
- The API key lives only in an environment variable and is never sent to the browser or written to logs.
- Search results are cached for 24 hours, and the site never makes more than 90 Pixabay calls a minute (their limit is 100).
- Search results show Pixabay's thumbnails temporarily. Pictures on the picture page, in collections, in the editor and in downloads are downloaded once and served from this server's own copy for 24 hours, so the site does not permanently link to Pixabay's files.
- Every picture shows its photographer with a link back.
- Full-resolution originals need Pixabay's own approval, so "Large" is up to 1280 px.

**Openverse**
- Works without a key (about 1 request per second, 20 results per page). A free key is optional and gives higher limits.
- Pictures are served from this server, and every picture shows its creator, license and a link to the original page.

## Run it on your own computer

```bash
git clone https://github.com/mark09552042072/picfinder.git
cd picfinder
pip install -r requirements.txt
export PIXABAY_API_KEY="your-key-here"     # never commit a real key
export COOKIE_SECURE=0                      # only for http://localhost testing
python app.py                               # opens on http://localhost:8080
```

Open `http://localhost:8080/` for the start page and `/app` for the app. Check `/health` to see what is set up.

## Deploy on Render

1. Put this folder in its own GitHub repository.
2. Render → **New → Web Service** → pick the repo.
3. **Build command:** `pip install -r requirements.txt`
4. **Start command:** `gunicorn app:app --workers 1 --threads 8 --timeout 60`
   (One worker on purpose: the 24-hour cache and the rate limits are kept in memory.)
5. Add the environment variables below, then deploy.
6. Open `/health`. It should show `"search_ready": true`.

### Environment variables

| Name | Needed? | What it is |
|---|---|---|
| `PIXABAY_API_KEY` | **Yes** | Your Pixabay API key. Put it only in Render's Environment page. |
| `SUPABASE_URL` | For accounts | Your Supabase project URL (`https://xxxx.supabase.co`). |
| `SUPABASE_ANON_KEY` | For accounts | The public **anon / publishable** key. **Never** use the `service_role` / secret key. |
| `SECRET_KEY` | For accounts | A long random value that signs the login cookie (use Render's Generate button). |
| `OPENVERSE_CLIENT_ID`, `OPENVERSE_CLIENT_SECRET` | Optional | Free Openverse credentials for faster Creative Commons search. |
| `PIXABAY_ASSET_COUNT` | Optional | The Pixabay total shown in the picture count (default 6400000). |
| `SITE_NAME` | Optional | The name shown on the site (default `PicFinder`). |
| `COOKIE_SECURE` | Local only | Set to `0` only when testing on plain `http://localhost`. |

If the Supabase values are missing, accounts are simply turned off and the site works for guests.

### Turn on accounts (Supabase)

1. Create a Supabase project (a separate one for PicFinder keeps its users separate from other sites).
2. **SQL Editor → New query:** paste the whole of `supabase_setup.sql` and run it. It is safe to run twice.
3. **Authentication → URL Configuration:** set **Site URL** to your live address, and add `https://your-address/**` under Redirect URLs. Without this, the confirmation email link opens `localhost`.
4. **Authentication → Sign In / Providers → Email:** decide whether to require email confirmation. The free plan's built-in email sending is very limited, so a whole class signing up at once can be blocked. Turning confirmation off avoids that but means emails are not verified.
5. Add the three Supabase variables to Render and redeploy. `/health` should then show `"accounts": true`.

## Privacy

- Guests: no email, no account. Collections stay in the browser's own storage.
- Accounts: only the email address and the saved collections are kept, and each person can only see their own (enforced in the database with row level security).
- No tracking, no advertising, no analytics.
- Login uses a signed, HttpOnly cookie. Requests that change data must carry a custom header and a matching origin.
- This is a general note, not legal advice. Before real students sign up, check your school's rules and the Data Privacy Act of the Philippines.

## Project layout (every file)

| File | What it is |
|---|---|
| `app.py` | The server. Pages (`/` and `/app`), search for both sources, picture downloads served from this server, the picture count, rate limits, caching and security headers. |
| `accounts.py` | Sign up, sign in, sign out and saved collections, using Supabase. Turned off automatically if the Supabase variables are missing. |
| `supabase_setup.sql` | The database tables and privacy rules for collections. Run once in Supabase's SQL Editor. |
| `requirements.txt` | Python packages: Flask, requests, Gunicorn. |
| `.env.example` | A list of the environment variable names with empty values. Copy the names, never commit real keys. |
| `.gitignore` | Keeps secrets (`.env`) and Python cache files out of GitHub. |
| `README.md` | This file. |
| `templates/landing.html` | The start page (`/`): banner with swapping pictures, picture count, Sign in / Continue as guest. |
| `templates/index.html` | The app page (`/app`): header, menu, bottom tabs. The pages inside it are drawn by `app.js`. |
| `static/app.js` | The app itself: home, search, picture page, collections, account, editor and About pages. |
| `static/landing.js` | Start page code: picture count, the swapping banner (every 3 seconds, with a pause button), and the "email confirmed" message. |
| `static/app.css` | All the styling (light mode only) for both pages. |
| `static/banner1.webp` to `banner4.webp` | The four banner illustrations (made with AI). |
| `static/icon.svg` | The browser tab icon. |
| `static/fonts/poppins-*.woff` | The Poppins font (Regular, Medium, Bold), shrunk to Latin letters. |
| `static/fonts/FONT-LICENSE.txt` | The font's license notice (SIL Open Font License). |

## Known limits

- Pixabay has no API for its total number of pictures. The count uses the figure Pixabay publishes, which also includes videos and music, so it is approximate and is labeled that way.
- Free Render services sleep after about 15 minutes of no use, so the first visit can be slow. Free Supabase projects also pause after a period of no activity.
- The Openverse key is optional, but without it the first load of a page of thumbnails can be slow.
- Picture search quality depends on what Pixabay and Openverse return.

## Credits and licenses

- Pictures: [Pixabay](https://pixabay.com) (Pixabay Content License) and [Openverse](https://openverse.org) (each picture has its own Creative Commons license shown on its page).
- Font: Poppins, © The Poppins Project Authors, SIL Open Font License 1.1 (see `static/fonts/FONT-LICENSE.txt`).
- The banner illustrations were created with AI.
- Code license: *add the license you choose here (for example MIT), or leave all rights reserved.*

## Author

*Your name, school, and school year.*
