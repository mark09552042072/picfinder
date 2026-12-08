"""PicFinder accounts: optional sign-in with Supabase, and collections saved in the person's own account.

Only two environment values are needed: SUPABASE_URL and SUPABASE_ANON_KEY (the public "anon" key, never the service key).
Every database call is made WITH the signed-in person's own token, and the tables use row level security, so a person can
only ever read or change their own collections. The login token lives in a signed, HttpOnly cookie (never in JavaScript).
If the two values are missing, accounts are simply off and the site works for guests only."""
import os
import re
import time

import requests
from flask import Blueprint, jsonify, request, session

bp = Blueprint("accounts", __name__)
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
PIC = re.compile(r"^(\d{1,12}|ov_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$")
EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,200}\.[^@\s.]{2,}$")
MAX_COLLECTIONS, MAX_ITEMS = 20, 30
_guard_fast = {"fn": None}


class AcctError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.message, self.status = message, status


def _url():
    return os.environ.get("SUPABASE_URL", "").strip().rstrip("/")


def _anon():
    return os.environ.get("SUPABASE_ANON_KEY", "").strip()


def enabled():
    return _url().startswith("https://") and bool(_anon())


def _fail(e):
    return jsonify({"error": e.message}), e.status


def _guard():
    """Blocks cross-site requests: a custom header (a web page on another site cannot send it) and a matching Origin."""
    if request.headers.get("X-PF") != "1":
        raise AcctError("Request not allowed.", 403)
    origin = request.headers.get("Origin")
    if origin and re.sub(r"^https?://", "", origin) != request.host:
        raise AcctError("Request not allowed.", 403)
    if _guard_fast["fn"] and _guard_fast["fn"](300):
        raise AcctError("Too many requests too fast. Wait a few seconds and try again.", 429)


def _need_accounts():
    if not enabled():
        raise AcctError("Accounts are not set up yet. You can still use the site as a guest.", 503)


def _call(method, path, token=None, **kw):
    headers = {"apikey": _anon(), "Authorization": "Bearer " + (token or _anon())}
    headers.update(kw.pop("headers", {}))
    try:
        return requests.request(method, _url() + path, headers=headers, timeout=12, **kw)
    except requests.Timeout:
        raise AcctError("The account service took too long to answer. Try again in a moment.", 504)
    except requests.RequestException:
        raise AcctError("Could not reach the account service. Try again in a moment.", 502)


def _json(r):
    try:
        d = r.json()
        return d if isinstance(d, (dict, list)) else {}
    except ValueError:
        return {}


def _auth_error(r, signup=False):
    d = _json(r)
    d = d if isinstance(d, dict) else {}
    text = " ".join(str(d.get(k, "")) for k in ("msg", "message", "error_description", "error", "error_code")).lower()
    if r.status_code == 429 or "rate_limit" in text or "rate limit" in text:
        return AcctError("Too many tries, or too many emails sent. Wait a while and try again.", 429)
    if "invalid login" in text or "invalid_credentials" in text or "invalid_grant" in text:
        return AcctError("Wrong email or password.", 401)
    if "not confirmed" in text:
        return AcctError("Please confirm your email first. Check your inbox and spam folder.", 401)
    if "already registered" in text or "already exists" in text:
        return AcctError("That email already has an account. Try signing in.", 409)
    if "weak" in text or "password should" in text:
        return AcctError("That password is too weak. Use at least 8 characters.", 422)
    if "signup" in text and "disabled" in text:
        return AcctError("Creating accounts is turned off right now.", 403)
    if "valid" in text and "email" in text:
        return AcctError("That email address does not look right.", 422)
    return AcctError("%s did not work (error %d). Try again in a moment." % ("Creating the account" if signup else "Signing in", r.status_code), 502)


def _clean_creds():
    b = request.get_json(silent=True) or {}
    email = str(b.get("email", "")).strip().lower()[:254]
    pw = str(b.get("password", ""))
    if not EMAIL.match(email):
        raise AcctError("Type a valid email address.", 422)
    if not (8 <= len(pw) <= 72):
        raise AcctError("Use a password of 8 to 72 characters.", 422)
    return email, pw


def _start(data, email):
    at, rt = data.get("access_token"), data.get("refresh_token")
    if not (at and rt):
        return False
    session.clear()
    session.permanent = True
    session["sb"] = {"at": at, "rt": rt, "exp": int(time.time()) + int(data.get("expires_in") or 3600), "email": email}
    return True


def _refresh():
    sb = session.get("sb") or {}
    if not sb.get("rt"):
        raise AcctError("Please sign in again.", 401)
    r = _call("POST", "/auth/v1/token", params={"grant_type": "refresh_token"}, json={"refresh_token": sb["rt"]})
    d = _json(r)
    if not r.ok or not d.get("access_token"):
        session.clear()
        raise AcctError("Your session ended. Please sign in again.", 401)
    _start(d, sb.get("email", ""))


def _token():
    sb = session.get("sb")
    if not sb:
        raise AcctError("Please sign in first.", 401)
    if sb.get("exp", 0) - 30 < time.time():
        _refresh()
        sb = session.get("sb")
    return sb["at"]


def _rest(method, path, **kw):
    """A call to the database as the signed-in person. Retries once with a fresh token if the old one just expired."""
    r = _call(method, "/rest/v1/" + path, token=_token(), **kw)
    if r.status_code == 401:
        _refresh()
        r = _call(method, "/rest/v1/" + path, token=_token(), **kw)
    if r.status_code == 401:
        session.clear()
        raise AcctError("Your session ended. Please sign in again.", 401)
    if not r.ok:
        text = (str(_json(r).get("message", "")) + " " + str(_json(r).get("code", ""))) if isinstance(_json(r), dict) else ""
        if "limit_collections" in text:
            raise AcctError("You can have up to %d collections." % MAX_COLLECTIONS, 400)
        if "limit_items" in text:
            raise AcctError("A collection holds up to %d pictures." % MAX_ITEMS, 400)
        if r.status_code == 409 or "23505" in text:
            raise AcctError("You already have a collection with that name.", 409)
        raise AcctError("Could not save that (error %d). Try again in a moment." % r.status_code, 502)
    return r


def _clean_name(s):
    return re.sub(r"[\x00-\x1f]", "", str(s or "")).strip()[:30]


def _shape(row):
    items = sorted(row.get("collection_items") or [], key=lambda x: x.get("added_at") or "")
    return {"id": row["id"], "name": row["name"], "items": [{"id": i["pic_id"], "tags": i.get("tags", "")} for i in items]}


# ───────────────────────── routes ─────────────────────────
@bp.route("/api/me")
def me():
    sb = session.get("sb")
    return jsonify({"accounts": enabled(), "user": {"email": sb["email"]} if sb and enabled() else None})


def _auth(kind):
    try:
        _guard()
        _need_accounts()
        email, pw = _clean_creds()
        if kind == "signup":
            r = _call("POST", "/auth/v1/signup", json={"email": email, "password": pw})
        else:
            r = _call("POST", "/auth/v1/token", params={"grant_type": "password"}, json={"email": email, "password": pw})
        d = _json(r)
        if not r.ok:
            raise _auth_error(r, kind == "signup")
        if _start(d if isinstance(d, dict) else {}, email):
            return jsonify({"ok": True, "user": {"email": email}})
        if kind == "signup":                # the project asks people to confirm their email first
            return jsonify({"ok": True, "confirm": True})
        raise AcctError("Signing in did not work. Try again in a moment.", 502)
    except AcctError as e:
        return _fail(e)


@bp.route("/api/auth/signup", methods=["POST"])
def signup():
    return _auth("signup")


@bp.route("/api/auth/login", methods=["POST"])
def login():
    return _auth("login")


@bp.route("/api/auth/logout", methods=["POST"])
def logout():
    try:
        _guard()
    except AcctError as e:
        return _fail(e)
    sb = session.get("sb")
    session.clear()
    if sb and enabled():
        try:
            _call("POST", "/auth/v1/logout", token=sb.get("at"))
        except AcctError:
            pass
    return jsonify({"ok": True})


@bp.route("/api/collections", methods=["GET", "POST"])
def collections():
    try:
        if request.method == "POST":
            _guard()
        _need_accounts()
        if request.method == "GET":
            r = _rest("GET", "collections", params={"select": "id,name,created_at,collection_items(pic_id,tags,added_at)", "order": "created_at.asc"})
            return jsonify({"collections": [_shape(x) for x in _json(r)]})
        name = _clean_name((request.get_json(silent=True) or {}).get("name"))
        if not name:
            raise AcctError("Type a name first.", 422)
        r = _rest("POST", "collections", json={"name": name}, headers={"Prefer": "return=representation"})
        rows = _json(r)
        return jsonify({"collection": _shape(rows[0] if rows else {"id": "", "name": name})})
    except AcctError as e:
        return _fail(e)


@bp.route("/api/collections/<cid>", methods=["DELETE"])
def delete_collection(cid):
    try:
        _guard()
        _need_accounts()
        if not UUID.match(cid):
            raise AcctError("That collection was not found.", 404)
        _rest("DELETE", "collections", params={"id": "eq." + cid})
        return jsonify({"ok": True})
    except AcctError as e:
        return _fail(e)


@bp.route("/api/collections/<cid>/items", methods=["POST"])
def add_item(cid):
    try:
        _guard()
        _need_accounts()
        b = request.get_json(silent=True) or {}
        pic = str(b.get("pic_id", ""))
        if not UUID.match(cid) or not PIC.match(pic):
            raise AcctError("That picture or collection is not valid.", 422)
        _rest("POST", "collection_items", params={"on_conflict": "collection_id,pic_id"},
              json={"collection_id": cid, "pic_id": pic, "tags": str(b.get("tags", ""))[:300]},
              headers={"Prefer": "resolution=ignore-duplicates,return=minimal"})
        return jsonify({"ok": True})
    except AcctError as e:
        return _fail(e)


@bp.route("/api/collections/<cid>/items/<pic>", methods=["DELETE"])
def drop_item(cid, pic):
    try:
        _guard()
        _need_accounts()
        if not UUID.match(cid) or not PIC.match(pic):
            raise AcctError("That picture or collection is not valid.", 422)
        _rest("DELETE", "collection_items", params={"collection_id": "eq." + cid, "pic_id": "eq." + pic})
        return jsonify({"ok": True})
    except AcctError as e:
        return _fail(e)


@bp.route("/api/collections/import", methods=["POST"])
def import_guest():
    """Copies a guest's browser collections into the account. Skips names that already exist."""
    try:
        _guard()
        _need_accounts()
        incoming = (request.get_json(silent=True) or {}).get("collections")
        if not isinstance(incoming, list):
            raise AcctError("Nothing to add.", 422)
        r = _rest("GET", "collections", params={"select": "name"})
        have = {str(x.get("name", "")).lower() for x in _json(r)}
        added = skipped = 0
        for c in incoming[:MAX_COLLECTIONS]:
            name = _clean_name(c.get("name") if isinstance(c, dict) else "")
            if not name or name.lower() in have or len(have) >= MAX_COLLECTIONS:
                skipped += 1
                continue
            rows = _json(_rest("POST", "collections", json={"name": name}, headers={"Prefer": "return=representation"}))
            have.add(name.lower())
            cid = rows[0]["id"] if rows else None
            items, seen = [], set()
            for it in (c.get("items") if isinstance(c.get("items"), list) else [])[:MAX_ITEMS]:
                pic = str(it.get("pic_id", "")) if isinstance(it, dict) else ""
                if cid and PIC.match(pic) and pic not in seen:
                    seen.add(pic)
                    items.append({"collection_id": cid, "pic_id": pic, "tags": str(it.get("tags", ""))[:300]})
            if items:
                _rest("POST", "collection_items", json=items, headers={"Prefer": "return=minimal"})
            added += 1
        return jsonify({"ok": True, "added": added, "skipped": skipped})
    except AcctError as e:
        return _fail(e)


def init(app, too_fast):
    _guard_fast["fn"] = too_fast
    app.register_blueprint(bp)
    if not app.secret_key:
        app.secret_key = os.urandom(32)       # logins will not survive a restart: set SECRET_KEY
