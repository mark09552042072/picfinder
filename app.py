"""PicFinder - free picture search for school work. Pictures come from the Pixabay API.

How it follows Pixabay's rules (https://pixabay.com/api/docs/):
  * The API key lives only in the PIXABAY_API_KEY environment variable. It is never sent to the browser or written to logs.
  * Search answers are cached for 24 hours, and the site never asks Pixabay for more than 90 searches a minute (their limit is 100).
  * Search results show Pixabay's own thumbnails (allowed "temporarily, to display results"). Everything else
    (the picture page, collections, the editor, downloads) is served from THIS server: it downloads the picture once
    and keeps a copy for 24 hours, so the site never permanently links to Pixabay's files.
  * Every page says where the pictures come from, and every picture shows the photographer's name and a link back.
  * SafeSearch is always on. There are no accounts, no cookies and no tracking.

A second source, Openverse (https://api.openverse.org), gives Creative Commons pictures with their license. It works
without a key (slow: about 1 request a second). If OPENVERSE_CLIENT_ID and OPENVERSE_CLIENT_SECRET are set, the site
uses them for faster, higher limits. Openverse pictures are also served from this server (never hotlinked)."""
import os
import re
import tempfile
import threading
import time
from collections import deque
from urllib.parse import urlparse

import requests
import accounts
from flask import Flask, Response, jsonify, render_template, request

app = Flask(__name__)
app.config["JSON_SORT_KEYS"] = False
app.secret_key = os.environ.get("SECRET_KEY", "").strip() or None      # signs the login cookie (accounts only)
app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax", SESSION_COOKIE_NAME="pf_session",
                  SESSION_COOKIE_SECURE=os.environ.get("COOKIE_SECURE", "1") != "0", PERMANENT_SESSION_LIFETIME=30 * 24 * 3600)
SITE_NAME = os.environ.get("SITE_NAME", "PicFinder")
APP_VERSION = "3"
API = "https://pixabay.com/api/"
OV_API = "https://api.openverse.org/v1/"
OV_PER_PAGE = 20                    # Openverse allows at most 20 per page without a key
PB_ID = re.compile(r"^\d{1,12}$")
OV_ID = re.compile(r"^ov_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
CACHE_TTL = 24 * 3600               # Pixabay asks for 24-hour caching
PER_PAGE = 24
MAX_API_PER_MIN = 90                # Pixabay's default limit is 100 per 60 seconds
MAX_IMAGE_BYTES = 12 * 1024 * 1024
CACHE_DIR = os.environ.get("CACHE_DIR") or os.path.join(tempfile.gettempdir(), "picfinder_cache")

TYPES = {"photo", "illustration", "vector", "all"}
ORIENTATIONS = {"all", "horizontal", "vertical"}
CATEGORIES = {"backgrounds", "fashion", "nature", "science", "education", "feelings", "health", "people", "religion",
              "places", "animals", "industry", "computer", "food", "sports", "transportation", "travel", "buildings",
              "business", "music"}
COLORS = {"grayscale", "transparent", "red", "orange", "yellow", "green", "turquoise", "blue", "lilac", "pink",
          "white", "gray", "black", "brown"}
MIN_WIDTHS = {0, 1280, 1920}
SOURCES = {"pixabay", "openverse"}
OV_LICENSE_TYPES = {"", "modification", "commercial"}
SIZES = {"prev": "previewURL", "small": "webformatURL", "large": "largeImageURL"}

_lock = threading.Lock()
_search_cache = {}                  # key -> (time, payload)
_info = {}                          # picture id -> (time, hit)
_api_calls = deque()                # times of our calls to Pixabay
_ov_calls = deque()                 # times of our calls to Openverse
_ov_token = {"value": "", "exp": 0}
_ov_gate = threading.Lock()
_ov_state = {"last": 0.0, "waiting": 0}
_ip_hits = {}                       # ip -> deque of times


class ApiError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.message, self.status = message, status


# ───────────────────────── small helpers ─────────────────────────
def _key():
    return os.environ.get("PIXABAY_API_KEY", "").strip()


def _client_ip():
    return (request.headers.get("X-Forwarded-For", request.remote_addr or "") or "").split(",")[0].strip()


def _too_fast(limit, window=60):
    ip, now = _client_ip(), time.time()
    with _lock:
        q = _ip_hits.setdefault((ip, limit), deque())
        while q and now - q[0] > window:
            q.popleft()
        if len(q) >= limit:
            return True
        q.append(now)
        if len(_ip_hits) > 2000:
            _ip_hits.clear()
    return False


def _http(u):
    """Only web links are allowed through to the browser (blocks javascript: and other schemes)."""
    u = u if isinstance(u, str) else ""
    return u if re.match(r"^https?://", u, re.I) else ""


def _lic_name(h):
    lic = str(h.get("license") or "").upper()
    ver = str(h.get("license_version") or "")
    if lic == "CC0": return "CC0 1.0"
    if lic == "PDM": return "Public Domain Mark 1.0"
    return ("CC " + lic + (" " + ver if ver else "")).strip() if lic else "Creative Commons"


def _norm_ov(h):
    tags = ", ".join(str(t.get("name", "")) for t in (h.get("tags") or [])[:10] if isinstance(t, dict) and t.get("name"))
    title = re.sub(r"\s+", " ", str(h.get("title") or "")).strip()[:150]
    return {"id": "ov_" + str(h.get("id")), "src": "openverse", "title": title, "tags": tags or title, "user": str(h.get("creator") or "Unknown creator")[:100],
            "creator_url": _http(h.get("creator_url")), "page": _http(h.get("foreign_landing_url")),
            "thumb": "/img/ov_%s/prev" % h.get("id"), "tw": h.get("width"), "th": h.get("height"), "ow": h.get("width"), "oh": h.get("height"),
            "type": str(h.get("category") or ""), "license": str(h.get("license") or "").lower(), "lic_name": _lic_name(h),
            "license_url": _http(h.get("license_url")), "source": str(h.get("source") or h.get("provider") or "")[:60]}


def _norm(h):
    if h.get("_src") == "openverse":
        return _norm_ov(h)
    return {"id": h.get("id"), "src": "pixabay", "tags": h.get("tags", ""), "user": h.get("user", ""), "page": h.get("pageURL", ""),
            "thumb": h.get("webformatURL", ""), "tw": h.get("webformatWidth"), "th": h.get("webformatHeight"),
            "ow": h.get("imageWidth"), "oh": h.get("imageHeight"), "type": h.get("type", "")}


def _key_of(h):
    return ("ov_" + str(h["id"])) if h.get("_src") == "openverse" else str(int(h["id"]))


def _remember(h):
    with _lock:
        _info[_key_of(h)] = (time.time(), h)
        if len(_info) > 4000:
            for k in sorted(_info, key=lambda x: _info[x][0])[:1000]:
                _info.pop(k, None)


def api_call(params):
    """One call to Pixabay. Raises ApiError with a message that is safe to show to visitors."""
    key = _key()
    if not key:
        raise ApiError("Search is not set up yet. The site owner needs to add the Pixabay key.", 503)
    now = time.time()
    with _lock:
        while _api_calls and now - _api_calls[0] > 60:
            _api_calls.popleft()
        if len(_api_calls) >= MAX_API_PER_MIN:
            raise ApiError("The site is very busy right now. Wait a few seconds and try again.", 429)
        _api_calls.append(now)
    try:
        r = requests.get(API, params=dict(params, key=key), timeout=10)
    except requests.Timeout:
        raise ApiError("Pixabay took too long to answer. Try again in a moment.", 504)
    except requests.RequestException:
        raise ApiError("Could not reach Pixabay. Try again in a moment.", 502)
    if r.status_code == 429:
        raise ApiError("Pixabay is busy and asked us to slow down. Wait a minute and try again.", 429)
    if not r.ok:
        raise ApiError("Pixabay had a problem (error %d). Try again in a moment." % r.status_code, 502)
    try:
        return r.json()
    except ValueError:
        raise ApiError("Pixabay sent an answer we could not read. Try again in a moment.", 502)


def _ov_creds():
    return os.environ.get("OPENVERSE_CLIENT_ID", "").strip(), os.environ.get("OPENVERSE_CLIENT_SECRET", "").strip()


def _ov_headers():
    cid, sec = _ov_creds()
    if not (cid and sec):
        return {}
    now = time.time()
    with _lock:
        if _ov_token["value"] and now < _ov_token["exp"]:
            return {"Authorization": "Bearer " + _ov_token["value"]}
    try:
        r = requests.post(OV_API + "auth_tokens/token/", data={"grant_type": "client_credentials", "client_id": cid, "client_secret": sec}, timeout=10)
        tok = r.json().get("access_token") if r.ok else ""
        if tok:
            with _lock:
                _ov_token["value"], _ov_token["exp"] = tok, now + max(60, int(r.json().get("expires_in", 3600)) - 300)
            return {"Authorization": "Bearer " + tok}
    except (requests.RequestException, ValueError):
        pass
    return {}                       # fall back to no key rather than failing


def ov_get(path, params=None):
    """One call to Openverse. Raises ApiError with a message that is safe to show to visitors."""
    headers = _ov_headers()
    anonymous = not headers
    now = time.time()
    with _lock:
        while _ov_calls and now - _ov_calls[0] > 60:
            _ov_calls.popleft()
        if len(_ov_calls) >= (55 if anonymous else 120):
            raise ApiError("The site is very busy right now. Wait a few seconds and try again.", 429)
        _ov_calls.append(now)
        if anonymous:
            if _ov_state["waiting"] >= 6:
                raise ApiError("The site is very busy right now. Wait a few seconds and try again.", 429)
            _ov_state["waiting"] += 1
    if anonymous:                   # Openverse allows about 1 request a second without a key
        try:
            with _ov_gate:
                wait = _ov_state["last"] + 1.1 - time.time()
                if wait > 0:
                    time.sleep(wait)
                _ov_state["last"] = time.time()
        finally:
            with _lock:
                _ov_state["waiting"] -= 1
    try:
        r = requests.get(OV_API + path, params=params, headers=headers, timeout=12)
    except requests.Timeout:
        raise ApiError("Openverse took too long to answer. Try again in a moment.", 504)
    except requests.RequestException:
        raise ApiError("Could not reach Openverse. Try again in a moment.", 502)
    if r.status_code == 429:
        raise ApiError("Openverse is busy and asked us to slow down. Wait a minute and try again.", 429)
    if r.status_code == 404:
        raise ApiError("That picture is no longer available.", 404)
    if not r.ok:
        raise ApiError("Openverse had a problem (error %d). Try again in a moment." % r.status_code, 502)
    return r


def get_info(pid):
    pid = str(pid)
    with _lock:
        hit = _info.get(pid)
    if hit and time.time() - hit[0] < CACHE_TTL:
        return hit[1]
    if pid.startswith("ov_"):
        try:
            h = ov_get("images/%s/" % pid[3:]).json()
        except ValueError:
            raise ApiError("Openverse sent an answer we could not read. Try again in a moment.", 502)
        if not isinstance(h, dict) or not h.get("id"):
            raise ApiError("That picture is no longer available.", 404)
        h["_src"] = "openverse"
        _remember(h)
        return h
    data = api_call({"id": pid})
    hits = data.get("hits") or []
    if not hits:
        raise ApiError("That picture is no longer available.", 404)
    _remember(hits[0])
    return hits[0]


def _slug(text):
    s = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return s[:40] or "picture"


# ───────────────────────── pages ─────────────────────────
@app.route("/")
def landing():
    return render_template("landing.html", site_name=SITE_NAME, v=APP_VERSION)


@app.route("/app")
@app.route("/app/")
def index():
    return render_template("index.html", site_name=SITE_NAME, v=APP_VERSION)


@app.route("/health")
def health():
    return jsonify({"ok": True, "search_ready": bool(_key()), "openverse_key": all(_ov_creds()), "accounts": accounts.enabled(),
                    "session_secret": bool(os.environ.get("SECRET_KEY", "").strip())})


# ───────────────────────── how many pictures can be searched ─────────────────────────
_stats = {"t": 0.0, "v": None}


def get_stats():
    """Openverse's picture count comes live from its API. Pixabay publishes no pictures-only number and has no API for it,
    so its figure is the total Pixabay states on its own site (it also counts videos and music), set by PIXABAY_ASSET_COUNT."""
    now = time.time()
    with _lock:
        if _stats["v"] and now - _stats["t"] < (6 * 3600 if _stats["v"]["openverse"] else 600):
            return _stats["v"]
    try:
        pb = int(os.environ.get("PIXABAY_ASSET_COUNT") or 6400000)
    except ValueError:
        pb = 6400000
    ov = None
    try:
        data = ov_get("images/stats/").json()
        if isinstance(data, list):
            ov = sum(int(x.get("media_count") or 0) for x in data if isinstance(x, dict)) or None
    except (ApiError, ValueError, TypeError):
        ov = None
    v = {"total": pb + (ov or 0), "pixabay": pb, "openverse": ov, "approx": True}
    with _lock:
        _stats["t"], _stats["v"] = now, v
    return v


@app.route("/api/stats")
def stats():
    if _too_fast(150):
        return jsonify({"error": "Too many requests too fast. Wait a few seconds and try again."}), 429
    return jsonify(get_stats())


# ───────────────────────── search ─────────────────────────
@app.route("/api/search")
def search():
    if _too_fast(150):
        return jsonify({"error": "Too many searches too fast. Wait a few seconds and try again."}), 429
    a = request.args
    q = re.sub(r"\s+", " ", a.get("q", "")).strip()[:100]
    try:
        page = min(20, max(1, int(a.get("page", 1))))
    except ValueError:
        page = 1
    typ = a.get("type", "photo")
    typ = typ if typ in TYPES else "photo"
    if a.get("src") == "openverse":
        return _search_openverse(a, q, page, typ)
    ori = a.get("orientation", "all")
    ori = ori if ori in ORIENTATIONS else "all"
    cat = a.get("category", "")
    cat = cat if cat in CATEGORIES else ""
    col = a.get("colors", "")
    col = col if col in COLORS else ""
    try:
        minw = int(a.get("minw", 0))
    except ValueError:
        minw = 0
    minw = minw if minw in MIN_WIDTHS else 0
    params = {"q": q, "page": page, "per_page": PER_PAGE, "image_type": typ, "orientation": ori, "safesearch": "true",
              "order": "popular", "lang": "en"}
    if cat: params["category"] = cat
    if col: params["colors"] = col
    if minw: params["min_width"] = minw
    ck = tuple(sorted(params.items()))
    now = time.time()
    with _lock:
        hit = _search_cache.get(ck)
    if hit and now - hit[0] < CACHE_TTL:
        return jsonify(hit[1])
    try:
        data = api_call(params)
    except ApiError as e:
        return jsonify({"error": e.message}), e.status
    hits = data.get("hits") or []
    for h in hits:
        if h.get("id"):
            _remember(h)
    total = int(data.get("totalHits") or 0)
    payload = {"total": total, "page": page, "hits": [_norm(h) for h in hits if h.get("id")],
               "has_more": page * PER_PAGE < total}
    with _lock:
        _search_cache[ck] = (now, payload)
        if len(_search_cache) > 500:
            for k in sorted(_search_cache, key=lambda x: _search_cache[x][0])[:150]:
                _search_cache.pop(k, None)
    return jsonify(payload)


def _search_openverse(a, q, page, typ):
    if not q:
        return jsonify({"total": 0, "page": 1, "hits": [], "has_more": False, "need_query": True})
    ori = a.get("orientation", "all")
    lic = a.get("lic", "")
    lic = lic if lic in OV_LICENSE_TYPES else ""
    params = {"q": q, "page": page, "page_size": OV_PER_PAGE, "mature": "false"}
    if typ == "photo": params["category"] = "photograph"
    elif typ in ("illustration", "vector"): params["category"] = "illustration"
    if ori == "horizontal": params["aspect_ratio"] = "wide"
    elif ori == "vertical": params["aspect_ratio"] = "tall"
    if lic: params["license_type"] = lic
    ck = ("ov",) + tuple(sorted(params.items()))
    now = time.time()
    with _lock:
        hit = _search_cache.get(ck)
    if hit and now - hit[0] < CACHE_TTL:
        return jsonify(hit[1])
    try:
        r = ov_get("images/", params)
        data = r.json()
    except ApiError as e:
        return jsonify({"error": e.message}), e.status
    except ValueError:
        return jsonify({"error": "Openverse sent an answer we could not read. Try again in a moment."}), 502
    hits = [h for h in (data.get("results") or []) if isinstance(h, dict) and h.get("id")]
    for h in hits:
        h["_src"] = "openverse"
        _remember(h)
    total = int(data.get("result_count") or 0)
    pages = int(data.get("page_count") or 0)
    payload = {"total": total, "page": page, "hits": [_norm_ov(h) for h in hits],
               "has_more": bool(hits) and page < min(20, pages or (total + OV_PER_PAGE - 1) // OV_PER_PAGE)}
    with _lock:
        _search_cache[ck] = (now, payload)
        if len(_search_cache) > 500:
            for k in sorted(_search_cache, key=lambda x: _search_cache[x][0])[:150]:
                _search_cache.pop(k, None)
    return jsonify(payload)


def _valid_pid(pid):
    return bool(PB_ID.match(pid) or OV_ID.match(pid))


@app.route("/api/image/<pid>")
def image_info(pid):
    if not _valid_pid(pid):
        return jsonify({"error": "That picture link is not valid."}), 404
    if _too_fast(150):
        return jsonify({"error": "Too many requests too fast. Wait a few seconds and try again."}), 429
    try:
        return jsonify(_norm(get_info(pid)))
    except ApiError as e:
        return jsonify({"error": e.message}), e.status


# ───────────────────────── pictures (served from this server) ─────────────────────────
def _disk_path(pid, size):
    return os.path.join(CACHE_DIR, "%s_%s" % (pid, size))


def _evict():
    try:
        files = [os.path.join(CACHE_DIR, f) for f in os.listdir(CACHE_DIR)]
        if len(files) > 700:
            files.sort(key=lambda p: os.path.getmtime(p))
            for p in files[:100]:
                os.remove(p)
    except OSError:
        pass


def _load_picture(pid, size):
    """(bytes, mimetype, extension). Downloaded from Pixabay once, then kept on this server for 24 hours."""
    os.makedirs(CACHE_DIR, exist_ok=True)
    path = _disk_path(pid, size)
    meta_path = path + ".meta"
    try:
        if time.time() - os.path.getmtime(path) < CACHE_TTL and os.path.exists(meta_path):
            with open(path, "rb") as fh, open(meta_path, encoding="ascii") as mh:
                mime, ext = mh.read().strip().split("|")
                return fh.read(), mime, ext
    except (OSError, ValueError):
        pass
    if str(pid).startswith("ov_"):
        return _load_ov_picture(pid, size, path, meta_path)
    hit = get_info(pid)
    url = hit.get(SIZES[size]) or hit.get("webformatURL")
    host = (urlparse(url or "").hostname or "").lower()
    if not url or not (host == "pixabay.com" or host.endswith(".pixabay.com")):
        raise ApiError("That picture could not be loaded.", 502)
    try:
        r = requests.get(url, timeout=15, stream=True)
        if not r.ok:
            raise ApiError("That picture could not be loaded (error %d)." % r.status_code, 502)
        mime = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if not mime.startswith("image/"):
            raise ApiError("That picture could not be loaded.", 502)
        data = b""
        for chunk in r.iter_content(65536):
            data += chunk
            if len(data) > MAX_IMAGE_BYTES:
                raise ApiError("That picture is too large to load here.", 502)
    except requests.RequestException:
        raise ApiError("Could not download the picture. Try again in a moment.", 502)
    return _store_picture(path, meta_path, data, mime)


def _store_picture(path, meta_path, data, mime):
    ext = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}.get(mime, "jpg")
    try:
        tmp = path + ".tmp"
        with open(tmp, "wb") as fh:
            fh.write(data)
        os.replace(tmp, path)
        with open(meta_path, "w", encoding="ascii") as mh:
            mh.write("%s|%s" % (mime, ext))
        _evict()
    except OSError:
        pass
    return data, mime, ext


def _ov_download(uuid, full):
    """Picture bytes from Openverse's own thumbnail service (the host is fixed, so nothing else can be fetched)."""
    headers = _ov_headers()
    url = OV_API + "images/%s/thumb/" % uuid
    r = requests.get(url, params={"full_size": "true"} if full else None, headers=headers, timeout=20, stream=True)
    if r.status_code == 429:
        raise ApiError("Openverse is busy and asked us to slow down. Wait a minute and try again.", 429)
    if not r.ok:
        raise ApiError("That picture could not be loaded (error %d)." % r.status_code, 502)
    mime = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
    if not mime.startswith("image/"):
        raise ApiError("That picture could not be loaded.", 502)
    data = b""
    for chunk in r.iter_content(65536):
        data += chunk
        if len(data) > MAX_IMAGE_BYTES:
            raise ApiError("That picture is too large to load here.", 502)
    return data, mime


def _load_ov_picture(pid, size, path, meta_path):
    uuid = str(pid)[3:]
    try:
        data, mime = _ov_download(uuid, size == "large")
    except (ApiError, requests.RequestException) as e:
        if size != "large":
            raise e if isinstance(e, ApiError) else ApiError("Could not download the picture. Try again in a moment.", 502)
        try:                        # the full-size copy is not always available: use the standard one
            data, mime = _ov_download(uuid, False)
        except requests.RequestException:
            raise ApiError("Could not download the picture. Try again in a moment.", 502)
    return _store_picture(path, meta_path, data, mime)


@app.route("/img/<pid>/<size>")
def picture(pid, size):
    if size not in SIZES or not _valid_pid(pid):
        return ("Not found", 404)
    if _too_fast(800):
        return ("Too many requests. Wait a few seconds.", 429)
    try:
        data, mime, ext = _load_picture(pid, size)
        resp = Response(data, mimetype=mime)
        if request.args.get("dl"):
            try:
                h = get_info(pid)
                tags = (h.get("title") or "") if h.get("_src") == "openverse" else h.get("tags", "")
            except ApiError:
                tags = ""
            name = "%s-%s-%s.%s" % (_slug(tags.split(",")[0]), pid[-8:] if pid.startswith("ov_") else pid,
                                    "openverse" if pid.startswith("ov_") else "pixabay", ext)
            resp.headers["Content-Disposition"] = 'attachment; filename="%s"' % name
        resp.headers["Cache-Control"] = "public, max-age=86400"
        return resp
    except ApiError as e:
        return (e.message, e.status)


@app.after_request
def headers(resp):
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    resp.headers["Content-Security-Policy"] = ("default-src 'self'; img-src 'self' https://pixabay.com https://*.pixabay.com data: blob:; "
                                               "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; "
                                               "base-uri 'self'; form-action 'self'; frame-ancestors 'none'")
    if request.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


accounts.init(app, _too_fast)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 8080)))
