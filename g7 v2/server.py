"""G7 Manager v2 — Production Backend (FastAPI + SQLite)
- Official mode (no demo accounts / no demo login)
- Multi-device session auth (HttpOnly cookies backed by SQLite)
- Account expiration days + live countdown + automatic lock/unlock worker
- Automatic QR code generation & lookup for products/items
- Strict server-side & client-side RBAC (exact 5-role matrix preserved)
"""
from __future__ import annotations

import csv
import hashlib
import hmac
import io
import json
import os
import secrets
import shutil
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

# ---------------------------------------------------------------------------
# Paths & config
# ---------------------------------------------------------------------------
BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
DATA_DIR = Path(os.environ.get("G7_DATA_DIR", str(BASE_DIR / "data")))
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = Path(os.environ.get("G7_DB_PATH", str(DATA_DIR / "g7.db")))
META_PATH = BASE_DIR / "meta_config.json"

SESSION_COOKIE = "g7_session"
SESSION_TTL_DAYS = 14
PBKDF2_ITERS = 120_000

with open(META_PATH, "r", encoding="utf-8") as _f:
    META = json.load(_f)

MODULES = META["modules"]
ENTITIES = META["entities"]
ROLES = META["roles"]
PERMS_BY_ROLE: dict[str, dict[str, str]] = META["perms_by_role"]
ENTITY_MAP = {e["name"]: e for e in ENTITIES}

# ---------------------------------------------------------------------------
# Optional QR library
# ---------------------------------------------------------------------------
try:
    import qrcode
    HAS_QRCODE = True
except ImportError:
    HAS_QRCODE = False

# ---------------------------------------------------------------------------
# Time helpers (UTC ISO-8601 internally, local Vietnam display)
# ---------------------------------------------------------------------------
VN_TZ = timezone(timedelta(hours=7))


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def fmt_dt(dt_obj: Optional[datetime] = None) -> str:
    d = dt_obj or now_utc().astimezone(VN_TZ)
    return d.strftime("%Y-%m-%d %H:%M:%S")


def fmt_iso(dt_obj: Optional[datetime]) -> str:
    if not dt_obj:
        return ""
    if dt_obj.tzinfo is None:
        dt_obj = dt_obj.replace(tzinfo=timezone.utc)
    return dt_obj.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s: str) -> Optional[datetime]:
    if not s:
        return None
    s = s.strip()
    for fmt in ("%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            d = datetime.strptime(s, fmt)
            if fmt.endswith("Z"):
                return d.replace(tzinfo=timezone.utc)
            return d.replace(tzinfo=VN_TZ).astimezone(timezone.utc)
        except ValueError:
            continue
    return None


def remaining_seconds(expires_at_str: str) -> Optional[int]:
    exp = parse_iso(expires_at_str)
    if not exp:
        return None
    return int((exp - now_utc()).total_seconds())


# ---------------------------------------------------------------------------
# Password hashing
# ---------------------------------------------------------------------------
def hash_pin(pin: str) -> str:
    salt = secrets.token_hex(12)
    dk = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt.encode("utf-8"), PBKDF2_ITERS)
    return f"pbkdf2${PBKDF2_ITERS}${salt}${dk.hex()}"


def verify_pin(pin: str, stored: str) -> bool:
    if not stored or not pin:
        return False
    if stored.startswith("pbkdf2$"):
        parts = stored.split("$")
        if len(parts) != 4:
            return False
        iters = int(parts[1])
        salt = parts[2]
        expected = parts[3]
        dk = hashlib.pbkdf2_hmac("sha256", pin.encode("utf-8"), salt.encode("utf-8"), iters)
        return hmac.compare_digest(dk.hex(), expected)
    # Fallback for legacy plaintext if ever manually inserted
    return hmac.compare_digest(stored, pin)


# ---------------------------------------------------------------------------
# SQLite helpers & migrations
# ---------------------------------------------------------------------------
_db_lock = threading.RLock()


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), timeout=15, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=OFF")
    return conn


def rows_to_list(rows) -> list[dict[str, Any]]:
    return [dict(r) for r in rows]


def init_db() -> None:
    with _db_lock:
        conn = get_conn()
        cur = conn.cursor()
        cur.executescript(
            """
            CREATE TABLE IF NOT EXISTS users(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              username TEXT UNIQUE NOT NULL,
              full_name TEXT NOT NULL DEFAULT '',
              role TEXT NOT NULL DEFAULT 'staff',
              phone TEXT NOT NULL DEFAULT '',
              pin TEXT NOT NULL DEFAULT '',
              active INTEGER NOT NULL DEFAULT 1,
              created_at TEXT NOT NULL DEFAULT '',
              duration_days INTEGER NOT NULL DEFAULT 0,
              expires_at TEXT NOT NULL DEFAULT '',
              auto_lock INTEGER NOT NULL DEFAULT 1,
              locked_reason TEXT NOT NULL DEFAULT '',
              last_login_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS sessions(
              token TEXT PRIMARY KEY,
              user_id INTEGER NOT NULL,
              expires_at TEXT NOT NULL,
              device_info TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS settings(
              key TEXT PRIMARY KEY,
              value TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS seqs(
              name TEXT PRIMARY KEY,
              val INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS categories(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL DEFAULT '',
              name TEXT NOT NULL,
              kind TEXT NOT NULL DEFAULT 'device',
              note TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS abbrs(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL,
              meaning TEXT NOT NULL,
              kind TEXT NOT NULL DEFAULT 'item',
              note TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS warehouses(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL DEFAULT '',
              name TEXT NOT NULL,
              address TEXT NOT NULL DEFAULT '',
              keeper_id INTEGER NOT NULL DEFAULT 0,
              active INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS items(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL DEFAULT '',
              name TEXT NOT NULL,
              abbr TEXT NOT NULL DEFAULT '',
              category_id INTEGER NOT NULL DEFAULT 0,
              unit TEXT NOT NULL DEFAULT 'cái',
              kind TEXT NOT NULL DEFAULT 'device',
              min_stock INTEGER NOT NULL DEFAULT 0,
              serial_tracked INTEGER NOT NULL DEFAULT 0,
              note TEXT NOT NULL DEFAULT '',
              photo TEXT NOT NULL DEFAULT '',
              active INTEGER NOT NULL DEFAULT 1,
              created_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS stock(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              item_id INTEGER NOT NULL,
              warehouse_id INTEGER NOT NULL,
              qty_total INTEGER NOT NULL DEFAULT 0,
              qty_avail INTEGER NOT NULL DEFAULT 0,
              qty_out INTEGER NOT NULL DEFAULT 0,
              qty_broken INTEGER NOT NULL DEFAULT 0,
              UNIQUE(item_id, warehouse_id)
            );
            CREATE TABLE IF NOT EXISTS stock_moves(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              item_id INTEGER NOT NULL,
              warehouse_id INTEGER NOT NULL DEFAULT 0,
              qty INTEGER NOT NULL DEFAULT 0,
              mtype TEXT NOT NULL DEFAULT 'in',
              ref_type TEXT NOT NULL DEFAULT '',
              ref_id INTEGER NOT NULL DEFAULT 0,
              ref_code TEXT NOT NULL DEFAULT '',
              note TEXT NOT NULL DEFAULT '',
              user_id INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS shows(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL DEFAULT '',
              title TEXT NOT NULL,
              customer TEXT NOT NULL DEFAULT '',
              location TEXT NOT NULL DEFAULT '',
              contact TEXT NOT NULL DEFAULT '',
              start_at TEXT NOT NULL DEFAULT '',
              end_at TEXT NOT NULL DEFAULT '',
              owner_id INTEGER NOT NULL DEFAULT 0,
              status TEXT NOT NULL DEFAULT 'draft',
              note TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS show_items(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              show_id INTEGER NOT NULL,
              item_id INTEGER NOT NULL,
              qty INTEGER NOT NULL DEFAULT 1,
              warehouse_id INTEGER NOT NULL DEFAULT 0,
              status TEXT NOT NULL DEFAULT 'reserved',
              note TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS dispatches(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL DEFAULT '',
              show_id INTEGER NOT NULL DEFAULT 0,
              warehouse_id INTEGER NOT NULL DEFAULT 0,
              created_by INTEGER NOT NULL DEFAULT 0,
              wh_by INTEGER NOT NULL DEFAULT 0,
              wh_at TEXT NOT NULL DEFAULT '',
              tech_by INTEGER NOT NULL DEFAULT 0,
              tech_at TEXT NOT NULL DEFAULT '',
              issued_by INTEGER NOT NULL DEFAULT 0,
              issued_at TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL DEFAULT 'draft',
              note TEXT NOT NULL DEFAULT '',
              reject_reason TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS dispatch_items(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              dispatch_id INTEGER NOT NULL,
              item_id INTEGER NOT NULL,
              qty_req INTEGER NOT NULL DEFAULT 1,
              qty_issued INTEGER NOT NULL DEFAULT 0,
              note TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS handovers(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL DEFAULT '',
              htype TEXT NOT NULL DEFAULT 'issue',
              show_id INTEGER NOT NULL DEFAULT 0,
              dispatch_id INTEGER NOT NULL DEFAULT 0,
              from_user INTEGER NOT NULL DEFAULT 0,
              to_user INTEGER NOT NULL DEFAULT 0,
              status TEXT NOT NULL DEFAULT 'pending',
              note TEXT NOT NULL DEFAULT '',
              created_by INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL DEFAULT '',
              confirmed_by INTEGER NOT NULL DEFAULT 0,
              confirmed_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS handover_items(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              handover_id INTEGER NOT NULL,
              item_id INTEGER NOT NULL,
              qty INTEGER NOT NULL DEFAULT 1,
              condition TEXT NOT NULL DEFAULT 'ok',
              note TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS returns(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL DEFAULT '',
              show_id INTEGER NOT NULL DEFAULT 0,
              warehouse_id INTEGER NOT NULL DEFAULT 0,
              created_by INTEGER NOT NULL DEFAULT 0,
              status TEXT NOT NULL DEFAULT 'draft',
              note TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL DEFAULT '',
              confirmed_by INTEGER NOT NULL DEFAULT 0,
              confirmed_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS return_items(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              return_id INTEGER NOT NULL,
              item_id INTEGER NOT NULL,
              qty_expected INTEGER NOT NULL DEFAULT 0,
              qty_returned INTEGER NOT NULL DEFAULT 0,
              condition TEXT NOT NULL DEFAULT 'ok',
              accessory TEXT NOT NULL DEFAULT '',
              note TEXT NOT NULL DEFAULT '',
              photo TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS repairs(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL DEFAULT '',
              item_id INTEGER NOT NULL DEFAULT 0,
              qty INTEGER NOT NULL DEFAULT 1,
              show_id INTEGER NOT NULL DEFAULT 0,
              reported_by INTEGER NOT NULL DEFAULT 0,
              description TEXT NOT NULL DEFAULT '',
              fault_pos TEXT NOT NULL DEFAULT '',
              photo TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL DEFAULT 'new',
              technician_id INTEGER NOT NULL DEFAULT 0,
              due_date TEXT NOT NULL DEFAULT '',
              cost INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL DEFAULT '',
              started_at TEXT NOT NULL DEFAULT '',
              done_at TEXT NOT NULL DEFAULT '',
              verified_by INTEGER NOT NULL DEFAULT 0,
              verified_at TEXT NOT NULL DEFAULT '',
              note TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS purchases(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL DEFAULT '',
              kind TEXT NOT NULL DEFAULT 'part',
              item_id INTEGER NOT NULL DEFAULT 0,
              item_name TEXT NOT NULL DEFAULT '',
              qty INTEGER NOT NULL DEFAULT 1,
              est_cost INTEGER NOT NULL DEFAULT 0,
              actual_cost INTEGER NOT NULL DEFAULT 0,
              supplier TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL DEFAULT 'requested',
              requested_by INTEGER NOT NULL DEFAULT 0,
              accountant_id INTEGER NOT NULL DEFAULT 0,
              accountant_at TEXT NOT NULL DEFAULT '',
              director_id INTEGER NOT NULL DEFAULT 0,
              director_at TEXT NOT NULL DEFAULT '',
              reject_reason TEXT NOT NULL DEFAULT '',
              pay_method TEXT NOT NULL DEFAULT '',
              pay_ref TEXT NOT NULL DEFAULT '',
              paid_at TEXT NOT NULL DEFAULT '',
              received_at TEXT NOT NULL DEFAULT '',
              warehouse_id INTEGER NOT NULL DEFAULT 0,
              note TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS stocktakes(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              code TEXT NOT NULL DEFAULT '',
              warehouse_id INTEGER NOT NULL DEFAULT 0,
              plan_date TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL DEFAULT 'open',
              assigned_to INTEGER NOT NULL DEFAULT 0,
              created_by INTEGER NOT NULL DEFAULT 0,
              created_at TEXT NOT NULL DEFAULT '',
              note TEXT NOT NULL DEFAULT '',
              reconciled_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS stocktake_items(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              stocktake_id INTEGER NOT NULL,
              item_id INTEGER NOT NULL,
              system_qty INTEGER NOT NULL DEFAULT 0,
              actual_qty INTEGER NOT NULL DEFAULT -1,
              reason TEXT NOT NULL DEFAULT '',
              photo TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS alerts(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              level TEXT NOT NULL DEFAULT 'info',
              atype TEXT NOT NULL DEFAULT '',
              title TEXT NOT NULL,
              body TEXT NOT NULL DEFAULT '',
              entity TEXT NOT NULL DEFAULT '',
              entity_id INTEGER NOT NULL DEFAULT 0,
              target_role TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL DEFAULT 'open',
              created_at TEXT NOT NULL DEFAULT '',
              resolved_at TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS audit(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              user_id INTEGER NOT NULL DEFAULT 0,
              user_name TEXT NOT NULL DEFAULT '',
              action TEXT NOT NULL DEFAULT '',
              entity TEXT NOT NULL DEFAULT '',
              entity_id INTEGER NOT NULL DEFAULT 0,
              detail TEXT NOT NULL DEFAULT '',
              created_at TEXT NOT NULL DEFAULT ''
            );
            """
        )

        # Safe column migrations for existing g7.db
        user_cols = {r["name"] for r in cur.execute("PRAGMA table_info(users)").fetchall()}
        for col, ddl in [
            ("duration_days", "INTEGER NOT NULL DEFAULT 0"),
            ("expires_at", "TEXT NOT NULL DEFAULT ''"),
            ("auto_lock", "INTEGER NOT NULL DEFAULT 1"),
            ("locked_reason", "TEXT NOT NULL DEFAULT ''"),
            ("last_login_at", "TEXT NOT NULL DEFAULT ''"),
        ]:
            if col not in user_cols:
                cur.execute(f"ALTER TABLE users ADD COLUMN {col} {ddl}")

        sess_cols = {r["name"] for r in cur.execute("PRAGMA table_info(sessions)").fetchall()}
        if "device_info" not in sess_cols:
            cur.execute("ALTER TABLE sessions ADD COLUMN device_info TEXT NOT NULL DEFAULT ''")

        # Default official settings if empty
        defaults = {
            "company_name": "CÔNG TY TNHH HIỆU ỨNG CÔNG NGHỆ VIỆT GIANG",
            "company_short": "G7 Manager",
            "company_addr": "",
            "company_phone": "",
            "email": "",
            "tax_code": "",
            "website": "",
            "currency": "VND",
            "stocktake_cycle_days": "90",
            "show_lead_hours": "24",
            "footer_note": "Phiếu chỉ có giá trị trong ngày",
            "bank_name": "",
            "bank_acc": "",
            "bank_owner": "",
        }
        for k, v in defaults.items():
            cur.execute("INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)", (k, v))

        # Optional env bootstrap for automated cloud deployment
        env_user = os.environ.get("ADMIN_USER", "").strip()
        env_pass = os.environ.get("ADMIN_PASS", "").strip()
        if env_user and env_pass:
            cnt = cur.execute("SELECT COUNT(*) FROM users WHERE role='director'").fetchone()[0]
            if cnt == 0:
                cur.execute(
                    "INSERT INTO users(username, full_name, role, phone, pin, active, created_at, duration_days, expires_at, auto_lock) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (env_user, "Giám đốc (Admin)", "director", "", hash_pin(env_pass), 1, fmt_dt(), 0, "", 0),
                )
        conn.commit()
        conn.close()


def next_code(conn: sqlite3.Connection, prefix: str) -> str:
    ym = now_utc().astimezone(VN_TZ).strftime("%y%m")
    key = f"{prefix}-{ym}"
    row = conn.execute("SELECT val FROM seqs WHERE name=?", (key,)).fetchone()
    val = (row["val"] + 1) if row else 1
    conn.execute("INSERT OR REPLACE INTO seqs(name, val) VALUES(?, ?)", (key, val))
    return f"{prefix}-{ym}-{val:03d}"


def write_audit(conn: sqlite3.Connection, user: Optional[dict], action: str, entity: str, entity_id: int = 0, detail: str = "") -> None:
    uid = user["id"] if user else 0
    uname = (user.get("full_name") or user.get("username")) if user else "Hệ thống"
    conn.execute(
        "INSERT INTO audit(user_id, user_name, action, entity, entity_id, detail, created_at) VALUES(?,?,?,?,?,?,?)",
        (uid, uname, action, entity, int(entity_id or 0), detail, fmt_dt()),
    )


def ensure_stock_row(conn: sqlite3.Connection, item_id: int, warehouse_id: int) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM stock WHERE item_id=? AND warehouse_id=?", (item_id, warehouse_id)).fetchone()
    if not row:
        conn.execute(
            "INSERT INTO stock(item_id, warehouse_id, qty_total, qty_avail, qty_out, qty_broken) VALUES(?,?,?,?,?,?)",
            (item_id, warehouse_id, 0, 0, 0, 0),
        )
        row = conn.execute("SELECT * FROM stock WHERE item_id=? AND warehouse_id=?", (item_id, warehouse_id)).fetchone()
    return row


def serialize_user(row: sqlite3.Row | dict) -> dict[str, Any]:
    d = dict(row)
    d.pop("pin", None)
    rem = remaining_seconds(d.get("expires_at") or "")
    d["remaining_seconds"] = rem
    d["is_expired"] = bool(rem is not None and rem <= 0)
    return d


# ---------------------------------------------------------------------------
# Automatic expiration lock/unlock sweep
# ---------------------------------------------------------------------------
def enforce_expirations(conn: sqlite3.Connection) -> int:
    """Lock any active non-director account whose expires_at has passed."""
    locked_count = 0
    now = now_utc()
    rows = conn.execute(
        "SELECT id, username, full_name, role, active, auto_lock, expires_at FROM users WHERE active=1 AND auto_lock=1 AND expires_at != ''"
    ).fetchall()
    for r in rows:
        if r["role"] == "director":
            continue
        exp = parse_iso(r["expires_at"])
        if exp and exp <= now:
            conn.execute(
                "UPDATE users SET active=0, locked_reason='expired' WHERE id=?",
                (r["id"],),
            )
            conn.execute("DELETE FROM sessions WHERE user_id=?", (r["id"],))
            write_audit(conn, None, "auto_lock", "users", r["id"], f"Tự động khóa tài khoản '{r['username']}' do hết hạn sử dụng")
            locked_count += 1
    # Also prune expired sessions
    conn.execute("DELETE FROM sessions WHERE expires_at < ?", (fmt_iso(now),))
    return locked_count


def _expiration_worker() -> None:
    while True:
        time.sleep(30)
        try:
            with _db_lock:
                conn = get_conn()
                changed = enforce_expirations(conn)
                if changed:
                    conn.commit()
                conn.close()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# App setup
# ---------------------------------------------------------------------------
app = FastAPI(title="G7 Manager v2", docs_url=None, redoc_url=None)


@app.on_event("startup")
def on_startup() -> None:
    init_db()
    with _db_lock:
        conn = get_conn()
        enforce_expirations(conn)
        conn.commit()
        conn.close()
    t = threading.Thread(target=_expiration_worker, daemon=True)
    t.start()


# ---------------------------------------------------------------------------
# Auth & strict RBAC dependencies
# ---------------------------------------------------------------------------
def get_perms(role: str) -> dict[str, str]:
    return dict(PERMS_BY_ROLE.get(role, {}))


def get_current_user(request: Request) -> dict[str, Any]:
    tok = request.cookies.get(SESSION_COOKIE, "").strip()
    if not tok:
        raise HTTPException(status_code=401, detail="Chưa đăng nhập")
    with _db_lock:
        conn = get_conn()
        enforce_expirations(conn)
        conn.commit()
        row = conn.execute(
            """SELECT u.* FROM sessions s
               JOIN users u ON u.id = s.user_id
               WHERE s.token = ? AND s.expires_at > ?""",
            (tok, fmt_iso(now_utc())),
        ).fetchone()
        conn.close()
    if not row:
        raise HTTPException(status_code=401, detail="Phiên đăng nhập đã hết hạn")
    if not row["active"]:
        reason = "Tài khoản đã hết hạn sử dụng và bị tự động khóa." if row["locked_reason"] == "expired" else "Tài khoản đã bị khóa bởi quản trị viên."
        raise HTTPException(status_code=401, detail=reason)
    return serialize_user(row)


def require_perm(user: dict[str, Any], module: str, write: bool = False) -> None:
    perms = get_perms(user["role"])
    p = perms.get(module, "-")
    if p == "-" or not p:
        raise HTTPException(status_code=403, detail=f"Bạn không có quyền xem mục '{module}'.")
    if write and p != "rw":
        raise HTTPException(status_code=403, detail=f"Bạn chỉ có quyền xem, không được chỉnh sửa mục '{module}'.")


# ---------------------------------------------------------------------------
# Setup / Auth endpoints
# ---------------------------------------------------------------------------
@app.get("/api/health")
def api_health():
    return {"ok": True, "version": "2.0"}


@app.get("/api/setup-status")
def api_setup_status():
    with _db_lock:
        conn = get_conn()
        cnt = conn.execute("SELECT COUNT(*) FROM users WHERE role='director' AND active=1").fetchone()[0]
        conn.close()
    return {"needs_setup": cnt == 0}


@app.post("/api/setup")
async def api_setup(request: Request, response: Response):
    body = await request.json()
    username = str(body.get("username", "")).strip()
    full_name = str(body.get("full_name", "")).strip() or "Giám đốc"
    pin = str(body.get("pin", "")).strip()
    phone = str(body.get("phone", "")).strip()
    company_name = str(body.get("company_name", "")).strip()
    if len(username) < 3:
        raise HTTPException(400, "Tên đăng nhập tối thiểu 3 ký tự.")
    if len(pin) < 6:
        raise HTTPException(400, "Mật khẩu tối thiểu 6 ký tự.")
    with _db_lock:
        conn = get_conn()
        cnt = conn.execute("SELECT COUNT(*) FROM users WHERE role='director'").fetchone()[0]
        if cnt > 0:
            conn.close()
            raise HTTPException(400, "Hệ thống đã được khởi tạo tài khoản Giám đốc.")
        cur = conn.execute(
            "INSERT INTO users(username, full_name, role, phone, pin, active, created_at, duration_days, expires_at, auto_lock) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (username, full_name, "director", phone, hash_pin(pin), 1, fmt_dt(), 0, "", 0),
        )
        uid = cur.lastrowid
        if company_name:
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('company_name', ?)", (company_name,))
        tok = secrets.token_urlsafe(32)
        exp = fmt_iso(now_utc() + timedelta(days=SESSION_TTL_DAYS))
        ua = request.headers.get("user-agent", "")[:120]
        conn.execute("INSERT INTO sessions(token, user_id, expires_at, device_info) VALUES(?,?,?,?)", (tok, uid, exp, ua))
        write_audit(conn, {"id": uid, "username": username, "full_name": full_name}, "setup", "users", uid, "Khởi tạo hệ thống chính thức")
        conn.commit()
        conn.close()
    response.set_cookie(SESSION_COOKIE, tok, httponly=True, samesite="lax", max_age=SESSION_TTL_DAYS * 86400, path="/")
    return {"ok": True}


@app.post("/api/login")
async def api_login(request: Request, response: Response):
    body = await request.json()
    username = str(body.get("username", "")).strip()
    pin = str(body.get("pin", "")).strip()
    if not username or not pin:
        raise HTTPException(400, "Vui lòng nhập tên đăng nhập và mật khẩu.")
    with _db_lock:
        conn = get_conn()
        enforce_expirations(conn)
        conn.commit()
        row = conn.execute("SELECT * FROM users WHERE lower(username)=lower(?)", (username,)).fetchone()
        if not row or not verify_pin(pin, row["pin"]):
            conn.close()
            raise HTTPException(401, "Sai tên đăng nhập hoặc mật khẩu.")
        if not row["active"]:
            msg = "Tài khoản đã hết hạn sử dụng và bị tự động khóa. Liên hệ Admin để gia hạn." if row["locked_reason"] == "expired" else "Tài khoản đã bị khóa. Liên hệ Admin để mở khóa."
            conn.close()
            raise HTTPException(403, msg)
        tok = secrets.token_urlsafe(32)
        exp = fmt_iso(now_utc() + timedelta(days=SESSION_TTL_DAYS))
        ua = request.headers.get("user-agent", "")[:120]
        conn.execute("INSERT INTO sessions(token, user_id, expires_at, device_info) VALUES(?,?,?,?)", (tok, row["id"], exp, ua))
        conn.execute("UPDATE users SET last_login_at=? WHERE id=?", (fmt_dt(), row["id"]))
        write_audit(conn, dict(row), "login", "users", row["id"], f"Đăng nhập từ thiết bị: {ua[:60]}")
        conn.commit()
        u = serialize_user(row)
        conn.close()
    response.set_cookie(SESSION_COOKIE, tok, httponly=True, samesite="lax", max_age=SESSION_TTL_DAYS * 86400, path="/")
    return {"ok": True, "user": u}


@app.post("/api/logout")
def api_logout(request: Request, response: Response):
    tok = request.cookies.get(SESSION_COOKIE, "").strip()
    if tok:
        with _db_lock:
            conn = get_conn()
            conn.execute("DELETE FROM sessions WHERE token=?", (tok,))
            conn.commit()
            conn.close()
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


# ---------------------------------------------------------------------------
# Meta & Lookups
# ---------------------------------------------------------------------------
@app.get("/api/meta")
def api_meta(user: dict = Depends(get_current_user)):
    perms = get_perms(user["role"])
    # Strictly filter modules & entities returned so disallowed items are never exposed
    allowed_modules = [m for m in MODULES if perms.get(m["key"], "-") != "-"]
    allowed_entities = [e for e in ENTITIES if perms.get(e["module"], "-") != "-"]
    return {
        "user": user,
        "perms": perms,
        "modules": allowed_modules,
        "entities": allowed_entities,
        "roles": ROLES,
    }


@app.get("/api/lookups")
def api_lookups(user: dict = Depends(get_current_user)):
    with _db_lock:
        conn = get_conn()
        items = rows_to_list(conn.execute("SELECT id, code, name, abbr, category_id, unit, kind, min_stock, active FROM items ORDER BY name").fetchall())
        warehouses = rows_to_list(conn.execute("SELECT id, code, name, address, keeper_id, active FROM warehouses ORDER BY name").fetchall())
        users = rows_to_list(conn.execute("SELECT id, username, full_name, role, active FROM users ORDER BY full_name, username").fetchall())
        categories = rows_to_list(conn.execute("SELECT id, code, name, kind FROM categories ORDER BY name").fetchall())
        shows = rows_to_list(conn.execute("SELECT id, code, title, customer, status, start_at FROM shows ORDER BY id DESC LIMIT 100").fetchall())
        settings = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM settings").fetchall()}
        conn.close()
    return {
        "items": items,
        "warehouses": warehouses,
        "users": users,
        "categories": categories,
        "shows": shows,
        "settings": settings,
    }


# ---------------------------------------------------------------------------
# Dashboard
# ---------------------------------------------------------------------------
@app.get("/api/dashboard")
def api_dashboard(user: dict = Depends(get_current_user)):
    with _db_lock:
        conn = get_conn()
        items_cnt = conn.execute("SELECT COUNT(*) FROM items WHERE active=1").fetchone()[0]
        sums = conn.execute("SELECT COALESCE(SUM(qty_total),0) t, COALESCE(SUM(qty_avail),0) a, COALESCE(SUM(qty_out),0) o, COALESCE(SUM(qty_broken),0) b FROM stock").fetchone()
        alerts_cnt = conn.execute("SELECT COUNT(*) FROM alerts WHERE status='open'").fetchone()[0]
        open_shows = conn.execute("SELECT COUNT(*) FROM shows WHERE status NOT IN ('returned','cancelled')").fetchone()[0]
        open_repairs = conn.execute("SELECT COUNT(*) FROM repairs WHERE status NOT IN ('verified','unrepairable')").fetchone()[0]
        pending_purchases = conn.execute("SELECT COUNT(*) FROM purchases WHERE status NOT IN ('received','rejected')").fetchone()[0]

        upcoming = rows_to_list(conn.execute(
            """SELECT s.*, COALESCE(u.full_name, u.username, '') owner_name,
               (SELECT COUNT(*) FROM show_items si WHERE si.show_id=s.id) item_count
               FROM shows s LEFT JOIN users u ON u.id=s.owner_id
               WHERE s.status NOT IN ('returned','cancelled')
               ORDER BY s.start_at ASC, s.id DESC LIMIT 8"""
        ).fetchall())
        alerts = rows_to_list(conn.execute("SELECT * FROM alerts WHERE status='open' ORDER BY id DESC LIMIT 8").fetchall())
        warehouses = rows_to_list(conn.execute(
            """SELECT w.id, w.name,
               COALESCE(SUM(st.qty_total),0) total,
               COALESCE(SUM(st.qty_avail),0) avail
               FROM warehouses w LEFT JOIN stock st ON st.warehouse_id=w.id
               GROUP BY w.id ORDER BY w.name"""
        ).fetchall())
        out_now = rows_to_list(conn.execute(
            """SELECT i.name item_name, w.name warehouse_name, st.qty_out
               FROM stock st JOIN items i ON i.id=st.item_id JOIN warehouses w ON w.id=st.warehouse_id
               WHERE st.qty_out > 0 ORDER BY st.qty_out DESC LIMIT 10"""
        ).fetchall())
        repairs = rows_to_list(conn.execute(
            """SELECT r.*, i.name item_name FROM repairs r
               LEFT JOIN items i ON i.id=r.item_id
               WHERE r.status NOT IN ('verified','unrepairable')
               ORDER BY r.id DESC LIMIT 8"""
        ).fetchall())
        conn.close()
    return {
        "kpi": {
            "items": items_cnt,
            "total": sums["t"],
            "avail": sums["a"],
            "out": sums["o"],
            "broken": sums["b"],
            "alerts": alerts_cnt,
            "open_shows": open_shows,
            "open_repairs": open_repairs,
            "pending_purchases": pending_purchases,
        },
        "upcoming": upcoming,
        "alerts": alerts,
        "warehouses": warehouses,
        "out_now": out_now,
        "repairs": repairs,
    }


# ---------------------------------------------------------------------------
# Generic Entity CRUD Engine
# ---------------------------------------------------------------------------
@app.get("/api/e/{ent_name}")
def api_entity_list(
    ent_name: str,
    q: str = "",
    page: int = Query(1, ge=1),
    size: int = Query(50, ge=1, le=500),
    user: dict = Depends(get_current_user),
):
    ent = ENTITY_MAP.get(ent_name)
    if not ent:
        raise HTTPException(404, f"Không tìm thấy bảng {ent_name}")
    require_perm(user, ent["module"], write=False)
    table = ent_name
    allowed_cols = [f["name"] for f in ent.get("fields", [])]
    with _db_lock:
        conn = get_conn()
        where = ""
        params: list[Any] = []
        if q.strip():
            like = f"%{q.strip()}%"
            search_cols = [c for c in allowed_cols if c not in ("pin",)]
            if search_cols:
                where = " WHERE " + " OR ".join([f"CAST({c} AS TEXT) LIKE ?" for c in search_cols])
                params = [like] * len(search_cols)
        total = conn.execute(f"SELECT COUNT(*) FROM {table}{where}", params).fetchone()[0]
        offset = (page - 1) * size
        rows = conn.execute(f"SELECT * FROM {table}{where} ORDER BY id DESC LIMIT ? OFFSET ?", params + [size, offset]).fetchall()
        conn.close()
    if ent_name == "users":
        out_rows = [serialize_user(r) for r in rows]
    else:
        out_rows = rows_to_list(rows)
    pages = max(1, (total + size - 1) // size)
    return {"rows": out_rows, "total": total, "page": page, "pages": pages}


@app.post("/api/e/{ent_name}")
async def api_entity_create(ent_name: str, request: Request, user: dict = Depends(get_current_user)):
    ent = ENTITY_MAP.get(ent_name)
    if not ent or ent.get("noWrite"):
        raise HTTPException(404, f"Không thể thêm vào bảng {ent_name}")
    require_perm(user, ent["module"], write=True)
    body = await request.json()
    with _db_lock:
        conn = get_conn()
        if ent_name == "users":
            username = str(body.get("username", "")).strip()
            if not username:
                conn.close()
                raise HTTPException(400, "Vui lòng nhập tên đăng nhập.")
            pin = str(body.get("pin", "")).strip()
            if len(pin) < 6:
                conn.close()
                raise HTTPException(400, "Mật khẩu phải từ 6 ký tự trở lên.")
            role = str(body.get("role", "staff")).strip() or "staff"
            full_name = str(body.get("full_name", "")).strip() or username
            phone = str(body.get("phone", "")).strip()
            active = int(body.get("active", 1) or 0)
            duration_days = max(0, int(body.get("duration_days", 0) or 0))
            auto_lock = 1 if int(body.get("auto_lock", 1) or 0) else 0
            expires_at = ""
            if role != "director" and duration_days > 0:
                expires_at = fmt_iso(now_utc() + timedelta(days=duration_days))
            elif body.get("expires_at") and role != "director":
                p = parse_iso(str(body.get("expires_at")))
                if p:
                    expires_at = fmt_iso(p)
            try:
                cur = conn.execute(
                    """INSERT INTO users(username, full_name, role, phone, pin, active, created_at, duration_days, expires_at, auto_lock, locked_reason)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                    (username, full_name, role, phone, hash_pin(pin), active, fmt_dt(), duration_days, expires_at, auto_lock, ""),
                )
            except sqlite3.IntegrityError:
                conn.close()
                raise HTTPException(400, f"Tên đăng nhập '{username}' đã tồn tại.")
            nid = cur.lastrowid
            write_audit(conn, user, "create", "users", nid, f"Tạo tài khoản {username} ({role}), thời hạn {duration_days} ngày")
            row = conn.execute("SELECT * FROM users WHERE id=?", (nid,)).fetchone()
            conn.commit()
            conn.close()
            return serialize_user(row)

        if ent_name == "items":
            name = str(body.get("name", "")).strip()
            if not name:
                conn.close()
                raise HTTPException(400, "Vui lòng nhập tên thiết bị / sản phẩm.")
            code = str(body.get("code", "")).strip()
            if not code:
                cnt = conn.execute("SELECT COALESCE(MAX(id),0)+1 FROM items").fetchone()[0]
                code = f"VT-{cnt:03d}"
            cur = conn.execute(
                """INSERT INTO items(code, name, abbr, category_id, unit, kind, min_stock, serial_tracked, note, photo, active, created_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    code,
                    name,
                    str(body.get("abbr", "")).strip(),
                    int(body.get("category_id", 0) or 0),
                    str(body.get("unit", "cái")).strip() or "cái",
                    str(body.get("kind", "device")).strip() or "device",
                    int(body.get("min_stock", 0) or 0),
                    int(body.get("serial_tracked", 0) or 0),
                    str(body.get("note", "")).strip(),
                    str(body.get("photo", "")).strip(),
                    int(body.get("active", 1) if body.get("active", "") != "" else 1),
                    fmt_dt(),
                ),
            )
            nid = cur.lastrowid
            write_audit(conn, user, "create", "items", nid, f"Thêm sản phẩm {code} - {name}")
            row = dict(conn.execute("SELECT * FROM items WHERE id=?", (nid,)).fetchone())
            conn.commit()
            conn.close()
            return row

        # Generic insert
        fields = [f["name"] for f in ent.get("fields", []) if f["name"] in body and f["name"] != "id"]
        vals = []
        for f in fields:
            fd = next((x for x in ent["fields"] if x["name"] == f), {})
            v = body[f]
            if fd.get("type") in ("num", "money", "bool", "ref"):
                v = int(float(v)) if v not in ("", None) else 0
            vals.append(v)
        cols_sql = ",".join(fields)
        ph_sql = ",".join(["?"] * len(fields))
        cur = conn.execute(f"INSERT INTO {ent_name}({cols_sql}) VALUES({ph_sql})", vals)
        nid = cur.lastrowid
        write_audit(conn, user, "create", ent_name, nid, f"Thêm mới {ent_name} #{nid}")
        row = dict(conn.execute(f"SELECT * FROM {ent_name} WHERE id=?", (nid,)).fetchone())
        conn.commit()
        conn.close()
        return row


@app.put("/api/e/{ent_name}")
@app.put("/api/e/{ent_name}/{item_id}")
async def api_entity_update(ent_name: str, request: Request, item_id: Optional[int] = None, user: dict = Depends(get_current_user)):
    ent = ENTITY_MAP.get(ent_name)
    if not ent or ent.get("noWrite"):
        raise HTTPException(404, f"Không thể cập nhật bảng {ent_name}")
    require_perm(user, ent["module"], write=True)
    body = await request.json()
    rid = int(item_id or body.get("id") or 0)
    if not rid:
        raise HTTPException(400, "Thiếu ID bản ghi.")
    with _db_lock:
        conn = get_conn()
        old = conn.execute(f"SELECT * FROM {ent_name} WHERE id=?", (rid,)).fetchone()
        if not old:
            conn.close()
            raise HTTPException(404, "Không tìm thấy bản ghi.")

        if ent_name == "users":
            updates = {}
            for k in ("username", "full_name", "role", "phone"):
                if k in body:
                    updates[k] = str(body[k]).strip()
            if "active" in body:
                updates["active"] = 1 if int(body["active"] or 0) else 0
                if updates["active"] == 1:
                    updates["locked_reason"] = ""
            if "auto_lock" in body:
                updates["auto_lock"] = 1 if int(body["auto_lock"] or 0) else 0
            if body.get("pin"):
                new_pin = str(body["pin"]).strip()
                if len(new_pin) < 6:
                    conn.close()
                    raise HTTPException(400, "Mật khẩu mới phải từ 6 ký tự trở lên.")
                updates["pin"] = hash_pin(new_pin)
            if "duration_days" in body:
                days = max(0, int(body.get("duration_days") or 0))
                updates["duration_days"] = days
                eff_role = updates.get("role", old["role"])
                if eff_role == "director" or days == 0:
                    updates["expires_at"] = ""
                else:
                    updates["expires_at"] = fmt_iso(now_utc() + timedelta(days=days))
            elif "expires_at" in body:
                exp_str = str(body["expires_at"] or "").strip()
                p = parse_iso(exp_str)
                updates["expires_at"] = fmt_iso(p) if p else ""
            if updates:
                set_sql = ",".join([f"{k}=?" for k in updates.keys()])
                conn.execute(f"UPDATE users SET {set_sql} WHERE id=?", list(updates.values()) + [rid])
            if updates.get("active") == 0:
                conn.execute("DELETE FROM sessions WHERE user_id=?", (rid,))
            write_audit(conn, user, "update", "users", rid, f"Cập nhật tài khoản {old['username']}")
            row = conn.execute("SELECT * FROM users WHERE id=?", (rid,)).fetchone()
            conn.commit()
            conn.close()
            return serialize_user(row)

        if ent_name == "alerts" and "status" in body:
            resolved_at = fmt_dt() if body["status"] == "resolved" else ""
            conn.execute("UPDATE alerts SET status=?, resolved_at=? WHERE id=?", (body["status"], resolved_at, rid))
            write_audit(conn, user, "update", "alerts", rid, f"Trạng thái cảnh báo: {body['status']}")
            row = dict(conn.execute("SELECT * FROM alerts WHERE id=?", (rid,)).fetchone())
            conn.commit()
            conn.close()
            return row

        fields = [f["name"] for f in ent.get("fields", []) if f["name"] in body and f["name"] != "id"]
        if fields:
            vals = []
            for f in fields:
                fd = next((x for x in ent["fields"] if x["name"] == f), {})
                v = body[f]
                if fd.get("type") in ("num", "money", "bool", "ref"):
                    v = int(float(v)) if v not in ("", None) else 0
                vals.append(v)
            set_sql = ",".join([f"{f}=?" for f in fields])
            conn.execute(f"UPDATE {ent_name} SET {set_sql} WHERE id=?", vals + [rid])
            write_audit(conn, user, "update", ent_name, rid, f"Cập nhật {ent_name} #{rid}")
        row = dict(conn.execute(f"SELECT * FROM {ent_name} WHERE id=?", (rid,)).fetchone())
        conn.commit()
        conn.close()
        return row


@app.delete("/api/e/{ent_name}/{item_id}")
def api_entity_delete(ent_name: str, item_id: int, user: dict = Depends(get_current_user)):
    ent = ENTITY_MAP.get(ent_name)
    if not ent or ent.get("noDel") or ent.get("noWrite"):
        raise HTTPException(404, f"Không thể xoá từ bảng {ent_name}")
    require_perm(user, ent["module"], write=True)
    if ent_name == "users" and item_id == user["id"]:
        raise HTTPException(400, "Bạn không thể tự xoá chính tài khoản đang đăng nhập.")
    with _db_lock:
        conn = get_conn()
        conn.execute(f"DELETE FROM {ent_name} WHERE id=?", (item_id,))
        if ent_name == "users":
            conn.execute("DELETE FROM sessions WHERE user_id=?", (item_id,))
        write_audit(conn, user, "delete", ent_name, item_id, f"Xoá {ent_name} #{item_id}")
        conn.commit()
        conn.close()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Dedicated Admin User Management (Expiration Countdown & Auto Lock/Unlock)
# ---------------------------------------------------------------------------
@app.post("/api/users/{user_id}/extend")
async def api_user_extend(user_id: int, request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "users", write=True)
    body = await request.json()
    days = int(body.get("days", 30) or 0)
    with _db_lock:
        conn = get_conn()
        row = conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if not row:
            conn.close()
            raise HTTPException(404, "Không tìm thấy tài khoản.")
        if days == 0:
            # Set unlimited
            conn.execute(
                "UPDATE users SET duration_days=0, expires_at='', active=1, locked_reason='' WHERE id=?",
                (user_id,),
            )
            detail = f"Chuyển tài khoản {row['username']} sang không giới hạn thời hạn"
        else:
            cur_exp = parse_iso(row["expires_at"]) if row["expires_at"] else None
            base = cur_exp if (cur_exp and cur_exp > now_utc()) else now_utc()
            new_exp = fmt_iso(base + timedelta(days=days))
            new_days = max(0, int(row["duration_days"] or 0)) + days if (cur_exp and cur_exp > now_utc()) else days
            conn.execute(
                "UPDATE users SET duration_days=?, expires_at=?, active=1, locked_reason='', auto_lock=1 WHERE id=?",
                (new_days, new_exp, user_id),
            )
            detail = f"Gia hạn tài khoản {row['username']} thêm {days} ngày (đến {new_exp})"
        write_audit(conn, user, "extend_user", "users", user_id, detail)
        updated = serialize_user(conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone())
        conn.commit()
        conn.close()
    return updated


@app.post("/api/users/{user_id}/toggle-lock")
async def api_user_toggle_lock(user_id: int, request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "users", write=True)
    if user_id == user["id"]:
        raise HTTPException(400, "Không thể tự khóa tài khoản đang đăng nhập.")
    with _db_lock:
        conn = get_conn()
        row = conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if not row:
            conn.close()
            raise HTTPException(404, "Không tìm thấy tài khoản.")
        new_active = 0 if row["active"] else 1
        reason = "manual" if new_active == 0 else ""
        # If unlocking an expired user, don't immediately re-lock them: give +1 day fallback if still expired
        if new_active == 1 and row["expires_at"]:
            exp = parse_iso(row["expires_at"])
            if exp and exp <= now_utc():
                conn.execute(
                    "UPDATE users SET active=1, locked_reason='', expires_at=?, duration_days=1 WHERE id=?",
                    (fmt_iso(now_utc() + timedelta(days=1)), user_id),
                )
                detail = f"Mở khóa tài khoản {row['username']} (tự cấp thêm 1 ngày để đăng nhập)"
            else:
                conn.execute("UPDATE users SET active=1, locked_reason='' WHERE id=?", (user_id,))
                detail = f"Mở khóa tài khoản {row['username']}"
        else:
            conn.execute("UPDATE users SET active=?, locked_reason=? WHERE id=?", (new_active, reason, user_id))
            if new_active == 0:
                conn.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))
            detail = f"{'Mở khóa' if new_active else 'Khóa'} tài khoản {row['username']}"
        write_audit(conn, user, "toggle_lock", "users", user_id, detail)
        updated = serialize_user(conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone())
        conn.commit()
        conn.close()
    return updated


@app.get("/api/users/{user_id}/sessions")
def api_user_sessions(user_id: int, user: dict = Depends(get_current_user)):
    require_perm(user, "users", write=False)
    with _db_lock:
        conn = get_conn()
        rows = rows_to_list(conn.execute("SELECT expires_at, device_info FROM sessions WHERE user_id=?", (user_id,)).fetchall())
        conn.close()
    return {"count": len(rows), "sessions": rows}


# ---------------------------------------------------------------------------
# QR Code Generation & Product Lookup
# ---------------------------------------------------------------------------
@app.get("/api/qr")
def api_qr(text: str = Query(..., min_length=1, max_length=500)):
    if HAS_QRCODE:
        qr = qrcode.QRCode(version=1, error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=8, border=2)
        qr.add_data(text)
        qr.make(fit=True)
        img = qr.make_image(fill_color="#0b1526", back_color="white")
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        buf.seek(0)
        return StreamingResponse(buf, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})
    raise HTTPException(501, "Chưa cài thư viện qrcode trên máy chủ (chạy: pip install qrcode[pil]).")


@app.get("/api/qr/lookup/{code:path}")
def api_qr_lookup(code: str, user: dict = Depends(get_current_user)):
    c = code.strip()
    if c.startswith("G7:ITEM:"):
        c = c.replace("G7:ITEM:", "", 1).strip()
    with _db_lock:
        conn = get_conn()
        row = conn.execute(
            "SELECT * FROM items WHERE lower(code)=lower(?) OR lower(abbr)=lower(?) OR CAST(id AS TEXT)=? LIMIT 1",
            (c, c, c),
        ).fetchone()
        if not row:
            conn.close()
            raise HTTPException(404, f"Không tìm thấy sản phẩm có mã '{c}'.")
        st = rows_to_list(conn.execute(
            "SELECT st.*, w.name warehouse_name FROM stock st LEFT JOIN warehouses w ON w.id=st.warehouse_id WHERE st.item_id=?",
            (row["id"],),
        ).fetchall())
        conn.close()
    return {"item": dict(row), "stock": st}


# ---------------------------------------------------------------------------
# Stock & Item History
# ---------------------------------------------------------------------------
@app.get("/api/stock")
def api_stock(warehouse_id: Optional[int] = None, user: dict = Depends(get_current_user)):
    with _db_lock:
        conn = get_conn()
        if warehouse_id:
            rows = conn.execute(
                """SELECT st.*, i.code, i.name item_name, i.abbr, i.unit, i.min_stock, w.name warehouse_name
                   FROM stock st JOIN items i ON i.id=st.item_id JOIN warehouses w ON w.id=st.warehouse_id
                   WHERE st.warehouse_id=? ORDER BY i.name""",
                (warehouse_id,),
            ).fetchall()
        else:
            rows = conn.execute(
                """SELECT st.*, i.code, i.name item_name, i.abbr, i.unit, i.min_stock, w.name warehouse_name
                   FROM stock st JOIN items i ON i.id=st.item_id JOIN warehouses w ON w.id=st.warehouse_id
                   ORDER BY i.name, w.name"""
            ).fetchall()
        conn.close()
    return rows_to_list(rows)


@app.get("/api/items/{item_id}/history")
def api_item_history(item_id: int, user: dict = Depends(get_current_user)):
    with _db_lock:
        conn = get_conn()
        item = conn.execute("SELECT * FROM items WHERE id=?", (item_id,)).fetchone()
        if not item:
            conn.close()
            raise HTTPException(404, "Không tìm thấy thiết bị.")
        stock = rows_to_list(conn.execute(
            "SELECT st.*, w.name warehouse_name FROM stock st LEFT JOIN warehouses w ON w.id=st.warehouse_id WHERE st.item_id=?",
            (item_id,),
        ).fetchall())
        moves = rows_to_list(conn.execute(
            "SELECT m.*, w.name warehouse_name FROM stock_moves m LEFT JOIN warehouses w ON w.id=m.warehouse_id WHERE m.item_id=? ORDER BY m.id DESC LIMIT 100",
            (item_id,),
        ).fetchall())
        repairs = rows_to_list(conn.execute("SELECT * FROM repairs WHERE item_id=? ORDER BY id DESC LIMIT 50", (item_id,)).fetchall())
        shows = rows_to_list(conn.execute(
            """SELECT s.id, s.code, s.title, s.start_at, s.status, si.qty
               FROM show_items si JOIN shows s ON s.id=si.show_id WHERE si.item_id=? ORDER BY s.id DESC LIMIT 50""",
            (item_id,),
        ).fetchall())
        conn.close()
    return {"item": dict(item), "stock": stock, "moves": moves, "repairs": repairs, "shows": shows}


# ---------------------------------------------------------------------------
# Shows & Availability
# ---------------------------------------------------------------------------
@app.get("/api/shows")
def api_shows(user: dict = Depends(get_current_user)):
    require_perm(user, "shows", write=False)
    with _db_lock:
        conn = get_conn()
        rows = rows_to_list(conn.execute(
            """SELECT s.*, COALESCE(u.full_name, u.username, '') owner_name,
               (SELECT COUNT(*) FROM show_items si WHERE si.show_id=s.id) item_count
               FROM shows s LEFT JOIN users u ON u.id=s.owner_id ORDER BY s.id DESC"""
        ).fetchall())
        conn.close()
    return rows


@app.post("/api/shows")
async def api_show_create(request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "shows", write=True)
    b = await request.json()
    title = str(b.get("title", "")).strip()
    if not title:
        raise HTTPException(400, "Vui lòng nhập tên show.")
    with _db_lock:
        conn = get_conn()
        code = next_code(conn, "SH")
        cur = conn.execute(
            """INSERT INTO shows(code, title, customer, location, contact, start_at, end_at, owner_id, status, note, created_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
            (code, title, b.get("customer", ""), b.get("location", ""), b.get("contact", ""),
             b.get("start_at", ""), b.get("end_at", ""), int(b.get("owner_id") or user["id"]),
             b.get("status", "draft") or "draft", b.get("note", ""), fmt_dt()),
        )
        sid = cur.lastrowid
        write_audit(conn, user, "create", "shows", sid, f"Tạo show {code} - {title}")
        row = dict(conn.execute("SELECT * FROM shows WHERE id=?", (sid,)).fetchone())
        conn.commit()
        conn.close()
    return row


@app.get("/api/shows/{show_id}")
def api_show_detail(show_id: int, user: dict = Depends(get_current_user)):
    require_perm(user, "shows", write=False)
    with _db_lock:
        conn = get_conn()
        s = conn.execute("SELECT s.*, COALESCE(u.full_name, u.username, '') owner_name FROM shows s LEFT JOIN users u ON u.id=s.owner_id WHERE s.id=?", (show_id,)).fetchone()
        if not s:
            conn.close()
            raise HTTPException(404, "Không tìm thấy show.")
        items = rows_to_list(conn.execute(
            """SELECT si.*, i.code, i.name item_name, i.abbr, i.unit, w.name warehouse_name
               FROM show_items si LEFT JOIN items i ON i.id=si.item_id LEFT JOIN warehouses w ON w.id=si.warehouse_id
               WHERE si.show_id=?""",
            (show_id,),
        ).fetchall())
        dispatches = rows_to_list(conn.execute("SELECT * FROM dispatches WHERE show_id=? ORDER BY id DESC", (show_id,)).fetchall())
        conn.close()
    return {"show": dict(s), "items": items, "dispatches": dispatches}


@app.put("/api/shows/{show_id}")
async def api_show_update(show_id: int, request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "shows", write=True)
    b = await request.json()
    with _db_lock:
        conn = get_conn()
        allowed = ["title", "customer", "location", "contact", "start_at", "end_at", "owner_id", "status", "note"]
        upd = {k: b[k] for k in allowed if k in b}
        if upd:
            sql = ",".join([f"{k}=?" for k in upd.keys()])
            conn.execute(f"UPDATE shows SET {sql} WHERE id=?", list(upd.values()) + [show_id])
            write_audit(conn, user, "update", "shows", show_id, f"Cập nhật show #{show_id}")
        row = conn.execute("SELECT * FROM shows WHERE id=?", (show_id,)).fetchone()
        conn.commit()
        conn.close()
    return dict(row) if row else {}


@app.delete("/api/shows/{show_id}")
def api_show_delete(show_id: int, user: dict = Depends(get_current_user)):
    require_perm(user, "shows", write=True)
    with _db_lock:
        conn = get_conn()
        conn.execute("DELETE FROM show_items WHERE show_id=?", (show_id,))
        conn.execute("DELETE FROM shows WHERE id=?", (show_id,))
        write_audit(conn, user, "delete", "shows", show_id, f"Xoá show #{show_id}")
        conn.commit()
        conn.close()
    return {"ok": True}


@app.post("/api/shows/{show_id}/items")
async def api_show_add_item(show_id: int, request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "shows", write=True)
    b = await request.json()
    with _db_lock:
        conn = get_conn()
        cur = conn.execute(
            "INSERT INTO show_items(show_id, item_id, qty, warehouse_id, status, note) VALUES(?,?,?,?,?,?)",
            (show_id, int(b["item_id"]), max(1, int(b.get("qty", 1) or 1)), int(b.get("warehouse_id", 0) or 0), "reserved", b.get("note", "")),
        )
        sid = cur.lastrowid
        conn.commit()
        conn.close()
    return {"ok": True, "id": sid}


@app.delete("/api/show-items/{si_id}")
def api_show_del_item(si_id: int, user: dict = Depends(get_current_user)):
    require_perm(user, "shows", write=True)
    with _db_lock:
        conn = get_conn()
        conn.execute("DELETE FROM show_items WHERE id=?", (si_id,))
        conn.commit()
        conn.close()
    return {"ok": True}


@app.post("/api/shows/{show_id}/check")
def api_show_check(show_id: int, user: dict = Depends(get_current_user)):
    with _db_lock:
        conn = get_conn()
        s = conn.execute("SELECT * FROM shows WHERE id=?", (show_id,)).fetchone()
        if not s:
            conn.close()
            raise HTTPException(404, "Không tìm thấy show.")
        items = conn.execute(
            """SELECT si.*, i.name item_name, i.unit FROM show_items si
               LEFT JOIN items i ON i.id=si.item_id WHERE si.show_id=?""",
            (show_id,),
        ).fetchall()
        results = []
        shortages = 0
        for it in items:
            if it["warehouse_id"]:
                avail = conn.execute("SELECT COALESCE(SUM(qty_avail),0) FROM stock WHERE item_id=? AND warehouse_id=?", (it["item_id"], it["warehouse_id"])).fetchone()[0]
            else:
                avail = conn.execute("SELECT COALESCE(SUM(qty_avail),0) FROM stock WHERE item_id=?", (it["item_id"],)).fetchone()[0]
            need = int(it["qty"])
            lack = max(0, need - int(avail))
            if lack > 0:
                shortages += 1
            results.append({
                "item_id": it["item_id"],
                "item_name": it["item_name"],
                "unit": it["unit"],
                "need": need,
                "avail": avail,
                "lack": lack,
                "ok": lack == 0,
            })
        conn.close()
    return {"show_id": show_id, "shortages": shortages, "items": results}


# ---------------------------------------------------------------------------
# Dispatches, Handovers, Returns, Repairs, Purchases, Stocktakes
# ---------------------------------------------------------------------------
@app.get("/api/dispatches")
def api_dispatches(user: dict = Depends(get_current_user)):
    require_perm(user, "dispatches", write=False)
    with _db_lock:
        conn = get_conn()
        rows = rows_to_list(conn.execute(
            """SELECT d.*, s.code show_code, s.title show_title, w.name warehouse_name
               FROM dispatches d LEFT JOIN shows s ON s.id=d.show_id LEFT JOIN warehouses w ON w.id=d.warehouse_id
               ORDER BY d.id DESC"""
        ).fetchall())
        conn.close()
    return rows


@app.post("/api/dispatches")
async def api_dispatch_create(request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "dispatches", write=True)
    b = await request.json()
    with _db_lock:
        conn = get_conn()
        code = next_code(conn, "PX")
        cur = conn.execute(
            "INSERT INTO dispatches(code, show_id, warehouse_id, created_by, status, note, created_at) VALUES(?,?,?,?,?,?,?)",
            (code, int(b.get("show_id", 0) or 0), int(b.get("warehouse_id", 0) or 0), user["id"], "submitted", b.get("note", ""), fmt_dt()),
        )
        did = cur.lastrowid
        for it in b.get("items", []):
            conn.execute(
                "INSERT INTO dispatch_items(dispatch_id, item_id, qty_req, qty_issued, note) VALUES(?,?,?,?,?)",
                (did, int(it["item_id"]), int(it.get("qty_req", 1) or 1), 0, it.get("note", "")),
            )
        write_audit(conn, user, "create", "dispatches", did, f"Lập phiếu xuất {code}")
        conn.commit()
        conn.close()
    return {"ok": True, "id": did, "code": code}


@app.get("/api/dispatches/{did}")
def api_dispatch_detail(did: int, user: dict = Depends(get_current_user)):
    require_perm(user, "dispatches", write=False)
    with _db_lock:
        conn = get_conn()
        d = conn.execute("SELECT d.*, s.title show_title, w.name warehouse_name FROM dispatches d LEFT JOIN shows s ON s.id=d.show_id LEFT JOIN warehouses w ON w.id=d.warehouse_id WHERE d.id=?", (did,)).fetchone()
        if not d:
            conn.close()
            raise HTTPException(404, "Không tìm thấy phiếu xuất.")
        items = rows_to_list(conn.execute("SELECT di.*, i.name item_name, i.unit FROM dispatch_items di LEFT JOIN items i ON i.id=di.item_id WHERE di.dispatch_id=?", (did,)).fetchall())
        conn.close()
    return {"dispatch": dict(d), "items": items}


@app.post("/api/dispatches/{did}/{action}")
async def api_dispatch_action(did: int, action: str, request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "dispatches", write=True)
    b = await request.json() if (await request.body()) else {}
    with _db_lock:
        conn = get_conn()
        d = conn.execute("SELECT * FROM dispatches WHERE id=?", (did,)).fetchone()
        if not d:
            conn.close()
            raise HTTPException(404, "Không tìm thấy phiếu xuất.")
        if action == "wh-approve":
            conn.execute("UPDATE dispatches SET status='wh_approved', wh_by=?, wh_at=? WHERE id=?", (user["id"], fmt_dt(), did))
        elif action == "tech-approve":
            conn.execute("UPDATE dispatches SET status='tech_approved', tech_by=?, tech_at=? WHERE id=?", (user["id"], fmt_dt(), did))
        elif action == "reject":
            conn.execute("UPDATE dispatches SET status='rejected', reject_reason=? WHERE id=?", (b.get("reason", ""), did))
        elif action == "issue":
            ditems = conn.execute("SELECT * FROM dispatch_items WHERE dispatch_id=?", (did,)).fetchall()
            for it in ditems:
                qty = int(it["qty_req"])
                st = ensure_stock_row(conn, it["item_id"], d["warehouse_id"])
                conn.execute("UPDATE stock SET qty_avail=MAX(0,qty_avail-?), qty_out=qty_out+? WHERE id=?", (qty, qty, st["id"]))
                conn.execute("UPDATE dispatch_items SET qty_issued=? WHERE id=?", (qty, it["id"]))
                conn.execute(
                    "INSERT INTO stock_moves(item_id, warehouse_id, qty, mtype, ref_type, ref_id, ref_code, note, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                    (it["item_id"], d["warehouse_id"], -qty, "out", "dispatch", did, d["code"], "Xuất kho đi show", user["id"], fmt_dt()),
                )
            conn.execute("UPDATE dispatches SET status='issued', issued_by=?, issued_at=? WHERE id=?", (user["id"], fmt_dt(), did))
        else:
            conn.close()
            raise HTTPException(400, f"Thao tác không hợp lệ: {action}")
        write_audit(conn, user, action, "dispatches", did, f"{action} phiếu xuất {d['code']}")
        conn.commit()
        conn.close()
    return {"ok": True}


@app.get("/api/handovers")
def api_handovers(user: dict = Depends(get_current_user)):
    require_perm(user, "handovers", write=False)
    with _db_lock:
        conn = get_conn()
        rows = rows_to_list(conn.execute("SELECT h.*, s.title show_title FROM handovers h LEFT JOIN shows s ON s.id=h.show_id ORDER BY h.id DESC").fetchall())
        conn.close()
    return rows


@app.post("/api/handovers")
async def api_handover_create(request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "handovers", write=True)
    b = await request.json()
    with _db_lock:
        conn = get_conn()
        code = next_code(conn, "BG")
        cur = conn.execute(
            "INSERT INTO handovers(code, htype, show_id, dispatch_id, from_user, to_user, status, note, created_by, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (code, b.get("htype", "issue"), int(b.get("show_id", 0) or 0), int(b.get("dispatch_id", 0) or 0),
             int(b.get("from_user") or user["id"]), int(b.get("to_user", 0) or 0), "pending", b.get("note", ""), user["id"], fmt_dt()),
        )
        hid = cur.lastrowid
        for it in b.get("items", []):
            conn.execute("INSERT INTO handover_items(handover_id, item_id, qty, condition, note) VALUES(?,?,?,?,?)",
                         (hid, int(it["item_id"]), int(it.get("qty", 1) or 1), it.get("condition", "ok"), it.get("note", "")))
        write_audit(conn, user, "create", "handovers", hid, f"Tạo biên bản bàn giao {code}")
        conn.commit()
        conn.close()
    return {"ok": True, "id": hid, "code": code}


@app.post("/api/handovers/{hid}/{action}")
async def api_handover_action(hid: int, action: str, user: dict = Depends(get_current_user)):
    require_perm(user, "handovers", write=True)
    with _db_lock:
        conn = get_conn()
        if action == "confirm":
            conn.execute("UPDATE handovers SET status='confirmed', confirmed_by=?, confirmed_at=? WHERE id=?", (user["id"], fmt_dt(), hid))
        elif action == "reject":
            conn.execute("UPDATE handovers SET status='rejected' WHERE id=?", (hid,))
        write_audit(conn, user, action, "handovers", hid, f"{action} bàn giao #{hid}")
        conn.commit()
        conn.close()
    return {"ok": True}


@app.get("/api/returns")
def api_returns(user: dict = Depends(get_current_user)):
    require_perm(user, "returns", write=False)
    with _db_lock:
        conn = get_conn()
        rows = rows_to_list(conn.execute("SELECT r.*, s.title show_title, w.name warehouse_name FROM returns r LEFT JOIN shows s ON s.id=r.show_id LEFT JOIN warehouses w ON w.id=r.warehouse_id ORDER BY r.id DESC").fetchall())
        conn.close()
    return rows


@app.post("/api/returns")
async def api_return_create(request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "returns", write=True)
    b = await request.json()
    with _db_lock:
        conn = get_conn()
        code = next_code(conn, "PT")
        cur = conn.execute(
            "INSERT INTO returns(code, show_id, warehouse_id, created_by, status, note, created_at) VALUES(?,?,?,?,?,?,?)",
            (code, int(b.get("show_id", 0) or 0), int(b.get("warehouse_id", 0) or 0), user["id"], "submitted", b.get("note", ""), fmt_dt()),
        )
        rid = cur.lastrowid
        for it in b.get("items", []):
            conn.execute(
                "INSERT INTO return_items(return_id, item_id, qty_expected, qty_returned, condition, accessory, note) VALUES(?,?,?,?,?,?,?)",
                (rid, int(it["item_id"]), int(it.get("qty_expected", 0) or 0), int(it.get("qty_returned", 0) or 0),
                 it.get("condition", "ok"), it.get("accessory", ""), it.get("note", "")),
            )
        write_audit(conn, user, "create", "returns", rid, f"Tạo phiếu trả {code}")
        conn.commit()
        conn.close()
    return {"ok": True, "id": rid, "code": code}


@app.post("/api/returns/{rid}/confirm")
def api_return_confirm(rid: int, user: dict = Depends(get_current_user)):
    require_perm(user, "returns", write=True)
    with _db_lock:
        conn = get_conn()
        r = conn.execute("SELECT * FROM returns WHERE id=?", (rid,)).fetchone()
        if not r:
            conn.close()
            raise HTTPException(404, "Không tìm thấy phiếu trả.")
        items = conn.execute("SELECT * FROM return_items WHERE return_id=?", (rid,)).fetchall()
        for it in items:
            qty = int(it["qty_returned"] or 0)
            st = ensure_stock_row(conn, it["item_id"], r["warehouse_id"])
            if it["condition"] == "broken":
                conn.execute("UPDATE stock SET qty_out=MAX(0,qty_out-?), qty_broken=qty_broken+? WHERE id=?", (qty, qty, st["id"]))
            else:
                conn.execute("UPDATE stock SET qty_out=MAX(0,qty_out-?), qty_avail=qty_avail+? WHERE id=?", (qty, qty, st["id"]))
            conn.execute(
                "INSERT INTO stock_moves(item_id, warehouse_id, qty, mtype, ref_type, ref_id, ref_code, note, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                (it["item_id"], r["warehouse_id"], qty, "in" if it["condition"] != "broken" else "broken", "return", rid, r["code"], "Nhận trả đồ", user["id"], fmt_dt()),
            )
        conn.execute("UPDATE returns SET status='confirmed', confirmed_by=?, confirmed_at=? WHERE id=?", (user["id"], fmt_dt(), rid))
        write_audit(conn, user, "confirm", "returns", rid, f"Xác nhận phiếu trả {r['code']}")
        conn.commit()
        conn.close()
    return {"ok": True}


@app.get("/api/repairs")
def api_repairs(user: dict = Depends(get_current_user)):
    require_perm(user, "repairs", write=False)
    with _db_lock:
        conn = get_conn()
        rows = rows_to_list(conn.execute("SELECT r.*, i.name item_name, i.code item_code FROM repairs r LEFT JOIN items i ON i.id=r.item_id ORDER BY r.id DESC").fetchall())
        conn.close()
    return rows


@app.post("/api/repairs")
async def api_repair_create(request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "repairs", write=True)
    b = await request.json()
    with _db_lock:
        conn = get_conn()
        code = next_code(conn, "SC")
        cur = conn.execute(
            "INSERT INTO repairs(code, item_id, qty, show_id, reported_by, description, fault_pos, status, technician_id, due_date, cost, created_at, note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (code, int(b.get("item_id", 0) or 0), int(b.get("qty", 1) or 1), int(b.get("show_id", 0) or 0),
             user["id"], b.get("description", ""), b.get("fault_pos", ""), "new", int(b.get("technician_id", 0) or 0),
             b.get("due_date", ""), int(b.get("cost", 0) or 0), fmt_dt(), b.get("note", "")),
        )
        rid = cur.lastrowid
        write_audit(conn, user, "create", "repairs", rid, f"Báo hỏng {code}")
        conn.commit()
        conn.close()
    return {"ok": True, "id": rid, "code": code}


@app.put("/api/repairs/{rid}")
@app.post("/api/repairs/{rid}/{action}")
async def api_repair_update(rid: int, request: Request, action: Optional[str] = None, user: dict = Depends(get_current_user)):
    require_perm(user, "repairs", write=True)
    b = await request.json() if (await request.body()) else {}
    with _db_lock:
        conn = get_conn()
        status = b.get("status") or action
        if status:
            extra = ""
            if status == "accepted":
                extra = f", started_at='{fmt_dt()}', technician_id={user['id']}"
            elif status == "done":
                extra = f", done_at='{fmt_dt()}'"
            elif status == "verified":
                extra = f", verified_by={user['id']}, verified_at='{fmt_dt()}'"
            conn.execute(f"UPDATE repairs SET status=?{extra} WHERE id=?", (status, rid))
        if "cost" in b:
            conn.execute("UPDATE repairs SET cost=? WHERE id=?", (int(b.get("cost") or 0), rid))
        if "note" in b:
            conn.execute("UPDATE repairs SET note=? WHERE id=?", (str(b.get("note") or ""), rid))
        write_audit(conn, user, "update", "repairs", rid, f"Cập nhật sửa chữa #{rid} -> {status}")
        conn.commit()
        conn.close()
    return {"ok": True}


@app.get("/api/purchases")
def api_purchases(user: dict = Depends(get_current_user)):
    require_perm(user, "purchases", write=False)
    with _db_lock:
        conn = get_conn()
        rows = rows_to_list(conn.execute("SELECT * FROM purchases ORDER BY id DESC").fetchall())
        conn.close()
    return rows


@app.post("/api/purchases")
async def api_purchase_create(request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "purchases", write=True)
    b = await request.json()
    with _db_lock:
        conn = get_conn()
        code = next_code(conn, "MS")
        cur = conn.execute(
            """INSERT INTO purchases(code, kind, item_id, item_name, qty, est_cost, actual_cost, supplier, status, requested_by, warehouse_id, note, created_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (code, b.get("kind", "part"), int(b.get("item_id", 0) or 0), b.get("item_name", ""),
             int(b.get("qty", 1) or 1), int(b.get("est_cost", 0) or 0), int(b.get("actual_cost", 0) or 0),
             b.get("supplier", ""), "requested", user["id"], int(b.get("warehouse_id", 0) or 0), b.get("note", ""), fmt_dt()),
        )
        pid = cur.lastrowid
        write_audit(conn, user, "create", "purchases", pid, f"Đề nghị mua {code}")
        conn.commit()
        conn.close()
    return {"ok": True, "id": pid, "code": code}


@app.post("/api/purchases/{pid}/{action}")
async def api_purchase_action(pid: int, action: str, request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "purchases", write=True)
    b = await request.json() if (await request.body()) else {}
    with _db_lock:
        conn = get_conn()
        p = conn.execute("SELECT * FROM purchases WHERE id=?", (pid,)).fetchone()
        if not p:
            conn.close()
            raise HTTPException(404, "Không tìm thấy đề nghị mua.")
        if action == "process":
            conn.execute("UPDATE purchases SET status='processing', accountant_id=?, accountant_at=?, supplier=?, actual_cost=? WHERE id=?",
                         (user["id"], fmt_dt(), b.get("supplier", p["supplier"]), int(b.get("actual_cost") or p["est_cost"] or 0), pid))
        elif action == "approve":
            conn.execute("UPDATE purchases SET status='approved', director_id=?, director_at=? WHERE id=?", (user["id"], fmt_dt(), pid))
        elif action == "reject":
            conn.execute("UPDATE purchases SET status='rejected', reject_reason=? WHERE id=?", (b.get("reason", ""), pid))
        elif action == "pay":
            conn.execute("UPDATE purchases SET status='paid', pay_method=?, pay_ref=?, paid_at=? WHERE id=?",
                         (b.get("pay_method", "transfer"), b.get("pay_ref", ""), fmt_dt(), pid))
        elif action == "receive":
            conn.execute("UPDATE purchases SET status='received', received_at=? WHERE id=?", (fmt_dt(), pid))
            if p["item_id"] and p["warehouse_id"]:
                st = ensure_stock_row(conn, p["item_id"], p["warehouse_id"])
                conn.execute("UPDATE stock SET qty_total=qty_total+?, qty_avail=qty_avail+? WHERE id=?", (p["qty"], p["qty"], st["id"]))
        write_audit(conn, user, action, "purchases", pid, f"{action} mua sắm {p['code']}")
        conn.commit()
        conn.close()
    return {"ok": True}


@app.get("/api/stocktakes")
def api_stocktakes(user: dict = Depends(get_current_user)):
    require_perm(user, "stocktakes", write=False)
    with _db_lock:
        conn = get_conn()
        rows = rows_to_list(conn.execute("SELECT s.*, w.name warehouse_name FROM stocktakes s LEFT JOIN warehouses w ON w.id=s.warehouse_id ORDER BY s.id DESC").fetchall())
        conn.close()
    return rows


@app.post("/api/stocktakes")
async def api_stocktake_create(request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "stocktakes", write=True)
    b = await request.json()
    wid = int(b.get("warehouse_id", 0) or 0)
    with _db_lock:
        conn = get_conn()
        code = next_code(conn, "KK")
        cur = conn.execute(
            "INSERT INTO stocktakes(code, warehouse_id, plan_date, status, assigned_to, created_by, created_at, note) VALUES(?,?,?,?,?,?,?,?)",
            (code, wid, b.get("plan_date", ""), "open", int(b.get("assigned_to", 0) or 0), user["id"], fmt_dt(), b.get("note", "")),
        )
        sid = cur.lastrowid
        st_rows = conn.execute("SELECT item_id, qty_total FROM stock WHERE warehouse_id=?", (wid,)).fetchall()
        for r in st_rows:
            conn.execute("INSERT INTO stocktake_items(stocktake_id, item_id, system_qty, actual_qty) VALUES(?,?,?,?)",
                         (sid, r["item_id"], r["qty_total"], -1))
        write_audit(conn, user, "create", "stocktakes", sid, f"Tạo đợt kiểm kê {code}")
        conn.commit()
        conn.close()
    return {"ok": True, "id": sid, "code": code}


@app.post("/api/alerts/scan")
def api_alerts_scan(user: dict = Depends(get_current_user)):
    require_perm(user, "alerts", write=True)
    created = 0
    with _db_lock:
        conn = get_conn()
        low = conn.execute(
            """SELECT i.id, i.name, i.min_stock, w.name wname, st.qty_avail
               FROM stock st JOIN items i ON i.id=st.item_id JOIN warehouses w ON w.id=st.warehouse_id
               WHERE i.min_stock > 0 AND st.qty_avail < i.min_stock"""
        ).fetchall()
        for r in low:
            title = f"Tồn thấp: {r['name']} tại {r['wname']} ({r['qty_avail']}/{r['min_stock']})"
            exists = conn.execute("SELECT id FROM alerts WHERE title=? AND status='open'", (title,)).fetchone()
            if not exists:
                conn.execute(
                    "INSERT INTO alerts(level, atype, title, body, entity, entity_id, status, created_at) VALUES(?,?,?,?,?,?,?,?)",
                    ("warn", "low_stock", title, "Cần kiểm tra bổ sung tồn kho.", "items", r["id"], "open", fmt_dt()),
                )
                created += 1
        conn.commit()
        conn.close()
    return {"ok": True, "created": created}


# ---------------------------------------------------------------------------
# Settings, Reports CSV, Backup/Restore, Clear Demo
# ---------------------------------------------------------------------------
@app.get("/api/settings")
def api_settings_get(user: dict = Depends(get_current_user)):
    require_perm(user, "settings", write=False)
    with _db_lock:
        conn = get_conn()
        s = {r["key"]: r["value"] for r in conn.execute("SELECT key, value FROM settings").fetchall()}
        conn.close()
    return s


@app.put("/api/settings")
async def api_settings_put(request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "settings", write=True)
    body = await request.json()
    with _db_lock:
        conn = get_conn()
        for k, v in body.items():
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES(?, ?)", (str(k), str(v)))
        write_audit(conn, user, "update", "settings", 0, "Cập nhật cài đặt hệ thống")
        conn.commit()
        conn.close()
    return {"ok": True}


@app.get("/api/reports/{kind}")
def api_reports_csv(kind: str, user: dict = Depends(get_current_user)):
    require_perm(user, "reports", write=False)
    buf = io.StringIO()
    buf.write("\ufeff")  # UTF-8 BOM for Excel Vietnamese support
    w = csv.writer(buf)
    with _db_lock:
        conn = get_conn()
        if kind == "stock":
            w.writerow(["Mã", "Thiết bị", "Kho", "Tổng", "Khả dụng", "Đang đi show", "Hỏng"])
            for r in conn.execute("SELECT i.code, i.name, wn.name, st.qty_total, st.qty_avail, st.qty_out, st.qty_broken FROM stock st JOIN items i ON i.id=st.item_id JOIN warehouses wn ON wn.id=st.warehouse_id"):
                w.writerow(list(r))
        elif kind == "repairs":
            w.writerow(["Mã", "Thiết bị", "SL", "Mô tả lỗi", "Trạng thái", "Chi phí", "Ngày báo"])
            for r in conn.execute("SELECT r.code, i.name, r.qty, r.description, r.status, r.cost, r.created_at FROM repairs r LEFT JOIN items i ON i.id=r.item_id"):
                w.writerow(list(r))
        elif kind == "cost":
            w.writerow(["Mã", "Hạng mục", "SL", "Dự toán", "Thực tế", "Nhà cung cấp", "Trạng thái"])
            for r in conn.execute("SELECT code, item_name, qty, est_cost, actual_cost, supplier, status FROM purchases"):
                w.writerow(list(r))
        else:
            w.writerow(["Mã", "Tên", "Viết tắt", "Đơn vị", "Tồn tối thiểu"])
            for r in conn.execute("SELECT code, name, abbr, unit, min_stock FROM items"):
                w.writerow(list(r))
        conn.close()
    return Response(
        content=buf.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="g7-{kind}.csv"'},
    )


@app.get("/api/backup")
def api_backup(user: dict = Depends(get_current_user)):
    require_perm(user, "settings", write=True)
    if not DB_PATH.exists():
        raise HTTPException(404, "Chưa có file cơ sở dữ liệu.")
    return FileResponse(str(DB_PATH), filename=f"g7-backup-{now_utc().strftime('%Y%m%d')}.db", media_type="application/octet-stream")


@app.post("/api/restore")
async def api_restore(request: Request, user: dict = Depends(get_current_user)):
    require_perm(user, "settings", write=True)
    data = await request.body()
    if not data.startswith(b"SQLite format 3"):
        raise HTTPException(400, "File không phải cơ sở dữ liệu SQLite hợp lệ.")
    with _db_lock:
        shutil.copy2(str(DB_PATH), str(DATA_DIR / "g7-pre-restore.db"))
        DB_PATH.write_bytes(data)
    init_db()
    return {"ok": True}


@app.post("/api/admin/clear-demo")
def api_clear_demo(user: dict = Depends(get_current_user)):
    require_perm(user, "settings", write=True)
    tables = [
        "show_items", "shows", "dispatch_items", "dispatches",
        "handover_items", "handovers", "return_items", "returns",
        "repairs", "purchases", "stocktake_items", "stocktakes",
        "stock_moves", "alerts", "seqs"
    ]
    with _db_lock:
        conn = get_conn()
        for t in tables:
            conn.execute(f"DELETE FROM {t}")
        write_audit(conn, user, "clear_demo", "system", 0, "Đã xoá dữ liệu demo/giao dịch thử nghiệm")
        conn.commit()
        conn.close()
    return {"ok": True}


# ---------------------------------------------------------------------------
# Static frontend + SPA fallback
# ---------------------------------------------------------------------------
if WEB_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


@app.get("/{full_path:path}")
def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(404, "API không tồn tại.")
    target = WEB_DIR / full_path
    if full_path and target.is_file() and WEB_DIR in target.resolve().parents:
        return FileResponse(str(target))
    return FileResponse(str(WEB_DIR / "index.html"))


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", "8080"))
    uvicorn.run("server:app", host="0.0.0.0", port=port, reload=False)
