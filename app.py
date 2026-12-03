"""PicFinder - free picture search for school work. Pictures come from the Pixabay API.

How it follows Pixabay's rules (https://pixabay.com/api/docs/):
  * The API key lives only in the PIXABAY_API_KEY environment variable. It is never sent to the browser or written to logs.
  * Search answers are cached for 24 hours, and the site never asks Pixabay for more than 90 searches a minute (their limit is 100).
  * Search results show Pixabay's own thumbnails (allowed "temporarily, to display results"). Everything else
    (the picture page, collections, the editor, downloads) is served from THIS server: it downloads the picture once
    and keeps a copy for 24 hours, so the site never permanently links to Pixabay's files.
  * Every page says where the pictures come from, and every picture shows the photographer's name and a link back.
  * SafeSearch is always on. There are no accounts, no cookies and no tracking."""
import os
import re
import tempfile
import threading
import time
from collections import deque
from urllib.parse import urlparse

import requests
from flask import Flask, Response, jsonify, render_template, request

app = Flask(__name__)
app.config["JSON_SORT_KEYS"] = False
SITE_NAME = os.environ.get("SITE_NAME", "PicFinder")
APP_VERSION = "1"
API = "https://pixabay.com/api/"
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
SIZES = {"prev": "previewURL", "small": "webformatURL", "large": "largeImageURL"}

_lock = threading.Lock()
_search_cache = {}                  # key -> (time, payload)
_info = {}                          # picture id -> (time, hit)
_api_calls = deque()                # times of our calls to Pixabay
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


def _norm(h):
    return {"id": h.get("id"), "tags": h.get("tags", ""), "user": h.get("user", ""), "page": h.get("pageURL", ""),
            "thumb": h.get("webformatURL", ""), "tw": h.get("webformatWidth"), "th": h.get("webformatHeight"),
            "ow": h.get("imageWidth"), "oh": h.get("imageHeight"), "type": h.get("type", "")}


def _remember(h):
    with _lock:
        _info[int(h["id"])] = (time.time(), h)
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


def get_info(pid):
    with _lock:
        hit = _info.get(pid)
    if hit and time.time() - hit[0] < CACHE_TTL:
        return hit[1]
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
def index():
    return render_template("index.html", site_name=SITE_NAME, v=APP_VERSION)


@app.route("/health")
def health():
    return jsonify({"ok": True, "search_ready": bool(_key())})


# ───────────────────────── search ─────────────────────────
@app.route("/api/search")
def search():
    if _too_fast(60):
        return jsonify({"error": "Too many searches too fast. Wait a few seconds and try again."}), 429
    a = request.args
    q = re.sub(r"\s+", " ", a.get("q", "")).strip()[:100]
    try:
        page = min(20, max(1, int(a.get("page", 1))))
    except ValueError:
        page = 1
    typ = a.get("type", "photo")
    typ = typ if typ in TYPES else "photo"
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


@app.route("/api/image/<int:pid>")
def image_info(pid):
    if _too_fast(60):
        return jsonify({"error": "Too many requests too fast. Wait a few seconds and try again."}), 429
    try:
        return jsonify(_norm(get_info(pid)))
    except ApiError as e:
        return jsonify({"error": e.message}), e.status


# ───────────────────────── pictures (served from this server) ─────────────────────────
def _disk_path(pid, size):
    return os.path.join(CACHE_DIR, "%d_%s" % (pid, size))


def _evict():
    try:
        files = [os.path.join(CACHE_DIR, f) for f in os.listdir(CACHE_DIR)]
        if len(files) > 400:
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


@app.route("/img/<int:pid>/<size>")
def picture(pid, size):
    if size not in SIZES:
        return ("Not found", 404)
    if _too_fast(150):
        return ("Too many requests. Wait a few seconds.", 429)
    try:
        data, mime, ext = _load_picture(pid, size)
        resp = Response(data, mimetype=mime)
        if request.args.get("dl"):
            try:
                tags = get_info(pid).get("tags", "")
            except ApiError:
                tags = ""
            name = "%s-%d-pixabay.%s" % (_slug(tags.split(",")[0]), pid, ext)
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


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 8080)))
