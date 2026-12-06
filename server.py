import hashlib
import hmac
import json
import os
import re
import secrets
from datetime import datetime, timezone
from datetime import timedelta
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from dotenv import load_dotenv
from pymongo import MongoClient, ReplaceOne


ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")
MONGODB_URI = os.environ.get("MONGODB_URI", "").strip()

if not MONGODB_URI:
    raise SystemExit("MONGODB_URI is missing. Set it in the local .env file.")

client = MongoClient(MONGODB_URI, serverSelectionTimeoutMS=7000, appname="Coatline")
try:
    client.admin.command("ping")
except Exception as error:
    raise SystemExit(
        "MongoDB connection failed "
        f"({type(error).__name__}). Check the URI, network access, and Atlas IP allowlist."
    ) from None

database = client.get_default_database(default="coatline")
workspace_meta = database.get_collection("workspace_meta")
entity_collections = {
    "projects": database.get_collection("projects"),
    "materials": database.get_collection("warehouse_items"),
    "requests": database.get_collection("material_requests"),
    "issuances": database.get_collection("material_issues"),
    "receipts": database.get_collection("material_receipts"),
}
legacy_workspace = database.get_collection("workspace_state")
users_collection = database.get_collection("users")
roles_collection = database.get_collection("roles")
user_roles_collection = database.get_collection("user_roles")
sessions_collection = database.get_collection("sessions")
system_config = database.get_collection("system_config")
SESSION_COOKIE = "coatline_session"
SESSION_LIFETIME = timedelta(hours=12)
PASSWORD_ITERATIONS = 310_000

ROLE_DOCUMENTS = [
    {"id": "super-admin", "name": "Super Admin", "permissions": ["workspace.manage", "users.manage", "projects.manage", "warehouse.manage", "requests.review", "reports.view"]},
    {"id": "admin", "name": "Admin", "permissions": ["projects.manage", "warehouse.manage", "requests.review", "reports.view"]},
    {"id": "accountant", "name": "Accountant", "permissions": ["projects.view", "reports.view"]},
    {"id": "labour", "name": "Labour", "permissions": ["assigned_projects.view", "requests.create", "own_requests.view"]},
]
USER_DOCUMENTS = [
    {"id": "demo-meera", "name": "Meera Shah", "email": "meera@coatline.demo", "active": True, "demo": True},
    {"id": "demo-aarav", "name": "Aarav Kumar", "email": "aarav@coatline.demo", "active": True, "demo": True},
    {"id": "demo-nisha", "name": "Nisha Prasad", "email": "nisha@coatline.demo", "active": True, "demo": True},
    {"id": "demo-ravi", "name": "Ravi Kumar", "email": "ravi@coatline.demo", "active": True, "demo": True},
    {"id": "demo-suresh", "name": "Suresh N.", "email": "suresh@coatline.demo", "active": True, "demo": True},
    {"id": "demo-manoj", "name": "Manoj P.", "email": "manoj@coatline.demo", "active": True, "demo": True},
]
USER_ROLE_DOCUMENTS = [
    {"id": "demo-meera-super-admin", "userId": "demo-meera", "roleId": "super-admin"},
    {"id": "demo-aarav-admin", "userId": "demo-aarav", "roleId": "admin"},
    {"id": "demo-nisha-accountant", "userId": "demo-nisha", "roleId": "accountant"},
    {"id": "demo-ravi-labour", "userId": "demo-ravi", "roleId": "labour"},
    {"id": "demo-suresh-labour", "userId": "demo-suresh", "roleId": "labour"},
    {"id": "demo-manoj-labour", "userId": "demo-manoj", "roleId": "labour"},
]


class RevisionConflict(Exception):
    pass


def password_digest(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS)


def set_password_fields(user, password):
    salt = secrets.token_bytes(16)
    user["passwordSalt"] = salt.hex()
    user["passwordHash"] = password_digest(password, salt).hex()


def valid_email(value):
    return isinstance(value, str) and len(value) <= 254 and re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value.strip()) is not None


def role_for_user(user_id):
    assignment = user_roles_collection.find_one({"userId": user_id})
    if not assignment:
        return None
    return roles_collection.find_one({"id": assignment.get("roleId")})


def public_user(user):
    role = role_for_user(user["id"])
    if not role:
        return None
    return {
        "id": user["id"],
        "name": user.get("name", ""),
        "email": user.get("email", ""),
        "role": role["name"],
        "active": user.get("active", True),
        "demo": user.get("demo", False),
    }


def ensure_auth_indexes():
    for user in users_collection.find({"normalizedEmail": {"$exists": False}}, {"id": 1, "email": 1}):
        if user.get("email"):
            users_collection.update_one({"_id": user["_id"]}, {"$set": {"normalizedEmail": user["email"].strip().lower()}})
    users_collection.create_index("normalizedEmail", unique=True, sparse=True)
    user_roles_collection.create_index("userId", unique=True)
    sessions_collection.create_index("expiresAt", expireAfterSeconds=0)
    has_credentials = users_collection.count_documents({"passwordHash": {"$exists": True}}) > 0
    system_config.update_one(
        {"_id": "bootstrap"},
        {"$setOnInsert": {"completed": has_credentials}},
        upsert=True,
    )
    if has_credentials:
        system_config.update_one({"_id": "bootstrap"}, {"$set": {"completed": True}})


def seed_reference_collection(name, records):
    collection = database.get_collection(name)
    if collection.count_documents({}) == 0:
        collection.insert_many([{**record, "_id": record["id"]} for record in records])


def ensure_workspace_collections():
    names = set(database.list_collection_names())
    required = [workspace_meta, *entity_collections.values()]
    required.extend(database.get_collection(name) for name in ("users", "roles", "user_roles", "sessions", "system_config"))
    for collection in required:
        if collection.name not in names:
            database.create_collection(collection.name)
            names.add(collection.name)


def replace_entity_records(collection, records, session):
    if any(not isinstance(record, dict) or not isinstance(record.get("id"), str) or not record["id"] for record in records):
        raise ValueError("Every workspace record must have a string id")
    ids = [record["id"] for record in records]
    if len(ids) != len(set(ids)):
        raise ValueError("Workspace record ids must be unique")
    if ids:
        collection.delete_many({"_id": {"$nin": ids}}, session=session)
        collection.bulk_write(
            [ReplaceOne({"_id": record["id"]}, {**record, "_id": record["id"]}, upsert=True) for record in records],
            ordered=True,
            session=session,
        )
    else:
        collection.delete_many({}, session=session)


def migrate_legacy_workspace():
    metadata = workspace_meta.find_one({"_id": "primary"})
    if metadata and metadata.get("schemaVersion", 0) >= 2:
        return

    legacy = legacy_workspace.find_one({"_id": "primary"})
    old_state = legacy.get("state", {}) if legacy else {}
    if legacy and not isinstance(old_state, dict):
        raise RuntimeError("The legacy workspace snapshot is invalid; it was left unchanged")

    with client.start_session() as session:
        with session.start_transaction():
            for field, collection in entity_collections.items():
                records = old_state.get(field, [])
                if not isinstance(records, list):
                    raise RuntimeError(f"Legacy workspace field {field} is not an array")
                replace_entity_records(collection, records, session)
            workspace_meta.replace_one(
                {"_id": "primary"},
                {
                    "_id": "primary",
                    "revision": int(legacy.get("revision", 0)) if legacy else 0,
                    "schemaVersion": 2,
                    "updatedAt": datetime.now(timezone.utc),
                },
                upsert=True,
                session=session,
            )

    seed_reference_collection("roles", ROLE_DOCUMENTS)
    seed_reference_collection("users", USER_DOCUMENTS)
    seed_reference_collection("user_roles", USER_ROLE_DOCUMENTS)

    if legacy and "workspace_state_legacy_backup" not in database.list_collection_names():
        legacy_workspace.rename("workspace_state_legacy_backup")


def read_entity_records(collection):
    return list(collection.find({}, {"_id": 0}).sort("id", 1))


def read_workspace_state():
    metadata = workspace_meta.find_one({"_id": "primary"})
    if metadata is None:
        return None, 0
    result = {field: read_entity_records(collection) for field, collection in entity_collections.items()}
    if metadata["revision"] == 0 and not any(result.values()):
        return None, 0
    result["role"] = "Admin"
    return result, metadata["revision"]


class CoatlineHandler(SimpleHTTPRequestHandler):
    server_version = "Coatline/1.0"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_json(self, status, payload, headers=None):
        content = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(content)

    def request_json(self):
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > 64 * 1024:
                self.send_json(413, {"error": "Invalid request size"})
                return None
            body = json.loads(self.rfile.read(content_length))
        except (ValueError, json.JSONDecodeError):
            self.send_json(400, {"error": "Invalid JSON payload"})
            return None
        if not isinstance(body, dict):
            self.send_json(400, {"error": "Invalid request body"})
            return None
        return body

    def same_origin_request(self):
        origin = self.headers.get("Origin")
        return not origin or urlsplit(origin).netloc == self.headers.get("Host")

    def current_user(self):
        cookies = SimpleCookie()
        try:
            cookies.load(self.headers.get("Cookie", ""))
        except Exception:
            return None
        cookie = cookies.get(SESSION_COOKIE)
        if not cookie:
            return None
        token_hash = hashlib.sha256(cookie.value.encode("utf-8")).hexdigest()
        session = sessions_collection.find_one({"_id": token_hash, "expiresAt": {"$gt": datetime.now(timezone.utc)}})
        if not session:
            return None
        user = users_collection.find_one({"id": session["userId"], "active": True})
        if not user:
            sessions_collection.delete_one({"_id": token_hash})
            return None
        user["role"] = (role_for_user(user["id"]) or {}).get("name")
        return user

    def require_user(self):
        user = self.current_user()
        if not user:
            self.send_json(401, {"error": "Sign in required"})
            return None
        return user

    def require_super_admin(self):
        user = self.require_user()
        if user and user.get("role") != "Super Admin":
            self.send_json(403, {"error": "Super Admin access required"})
            return None
        return user

    def session_cookie(self, token, max_age):
        return f"{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}"

    def issue_session(self, user):
        token = secrets.token_urlsafe(32)
        expires_at = datetime.now(timezone.utc) + SESSION_LIFETIME
        sessions_collection.insert_one({
            "_id": hashlib.sha256(token.encode("utf-8")).hexdigest(),
            "userId": user["id"],
            "expiresAt": expires_at,
            "createdAt": datetime.now(timezone.utc),
        })
        summary = public_user(user)
        self.send_json(200, {"user": summary}, {"Set-Cookie": self.session_cookie(token, int(SESSION_LIFETIME.total_seconds()))})

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/api/auth/session":
            user = self.current_user()
            if user:
                self.send_json(200, {"authenticated": True, "user": public_user(user)})
            else:
                bootstrap = system_config.find_one({"_id": "bootstrap"}, {"completed": 1}) or {}
                self.send_json(200, {"authenticated": False, "setupRequired": not bootstrap.get("completed", False)})
            return
        if path == "/api/users":
            if not self.require_super_admin():
                return
            people = [public_user(user) for user in users_collection.find({}, {"_id": 0, "passwordHash": 0, "passwordSalt": 0, "normalizedEmail": 0})]
            self.send_json(200, {"users": [person for person in people if person]})
            return
        if path == "/api/directory/labour":
            if not self.require_user():
                return
            assignments = user_roles_collection.find({"roleId": "labour"}, {"userId": 1})
            people = []
            for assignment in assignments:
                user = users_collection.find_one({"id": assignment["userId"], "active": True})
                person = public_user(user) if user else None
                if person:
                    people.append(person)
            self.send_json(200, {"users": people})
            return
        if path == "/api/state":
            user = self.require_user()
            if not user:
                return
            state, revision = read_workspace_state()
            if state:
                state["role"] = user.get("role") or "Labour"
            self.send_json(200, {"state": state, "revision": revision})
            return
        if path == "/api/health":
            self.send_json(200, {"ok": True})
            return
        static_assets = {"/": "index.html", "/index.html": "index.html", "/styles.css": "styles.css", "/app.js": "app.js"}
        if path not in static_assets:
            self.send_json(404, {"error": "Not found"})
            return
        self.path = "/" + static_assets[path]
        super().do_GET()

    def do_POST(self):
        path = urlsplit(self.path).path
        if not self.same_origin_request():
            self.send_json(403, {"error": "Cross-origin request rejected"})
            return

        if path == "/api/auth/logout":
            cookies = SimpleCookie()
            try:
                cookies.load(self.headers.get("Cookie", ""))
                cookie = cookies.get(SESSION_COOKIE)
                if cookie:
                    token_hash = hashlib.sha256(cookie.value.encode("utf-8")).hexdigest()
                    sessions_collection.delete_one({"_id": token_hash})
            except Exception:
                pass
            self.send_json(200, {"ok": True}, {"Set-Cookie": self.session_cookie("", 0)})
            return

        body = self.request_json()
        if body is None:
            return

        if path == "/api/auth/login":
            email = body.get("email", "")
            password = body.get("password", "")
            if not valid_email(email) or not isinstance(password, str):
                self.send_json(400, {"error": "Enter a valid email and password"})
                return
            user = users_collection.find_one({"normalizedEmail": email.strip().lower(), "active": True})
            if not user or not user.get("passwordHash") or not user_roles_collection.find_one({"userId": user["id"]}):
                self.send_json(401, {"error": "Email or password is incorrect"})
                return
            try:
                supplied = password_digest(password, bytes.fromhex(user["passwordSalt"])).hex()
            except (KeyError, ValueError):
                self.send_json(401, {"error": "Email or password is incorrect"})
                return
            if not hmac.compare_digest(supplied, user["passwordHash"]):
                self.send_json(401, {"error": "Email or password is incorrect"})
                return
            self.issue_session(user)
            return

        if path == "/api/auth/setup":
            bootstrap = system_config.find_one({"_id": "bootstrap"})
            if not bootstrap or bootstrap.get("completed"):
                self.send_json(409, {"error": "Initial setup is already complete"})
                return
            name, email, password = body.get("name"), body.get("email"), body.get("password")
            if not isinstance(name, str) or not 2 <= len(name.strip()) <= 80 or not valid_email(email):
                self.send_json(400, {"error": "Enter a name and a valid email address"})
                return
            if not isinstance(password, str) or len(password) < 12 or len(password) > 128:
                self.send_json(400, {"error": "Password must be between 12 and 128 characters"})
                return
            user_id = "user-" + secrets.token_hex(12)
            user = {"_id": user_id, "id": user_id, "name": name.strip(), "email": email.strip(), "normalizedEmail": email.strip().lower(), "active": True, "demo": False, "createdAt": datetime.now(timezone.utc)}
            set_password_fields(user, password)
            try:
                with client.start_session() as session:
                    with session.start_transaction():
                        result = system_config.update_one(
                            {"_id": "bootstrap", "completed": False},
                            {"$set": {"completed": True, "ownerId": user_id}},
                            session=session,
                        )
                        if result.matched_count != 1:
                            raise RevisionConflict
                        users_collection.insert_one(user, session=session)
                        user_roles_collection.insert_one({"_id": user_id, "id": user_id, "userId": user_id, "roleId": "super-admin"}, session=session)
            except RevisionConflict:
                self.send_json(409, {"error": "Initial setup is already complete"})
                return
            except Exception as error:
                self.log_error("Initial account setup failed (%s)", type(error).__name__)
                self.send_json(503, {"error": "Could not create the initial account"})
                return
            self.issue_session(user)
            return

        if path == "/api/users":
            actor = self.require_super_admin()
            if not actor:
                return
            name, email, role_name, password = body.get("name"), body.get("email"), body.get("role"), body.get("password")
            if not isinstance(name, str) or not 2 <= len(name.strip()) <= 80 or not valid_email(email):
                self.send_json(400, {"error": "Enter a name and a valid email address"})
                return
            if not isinstance(password, str) or len(password) < 12 or len(password) > 128:
                self.send_json(400, {"error": "Password must be between 12 and 128 characters"})
                return
            role = roles_collection.find_one({"name": role_name})
            if not role:
                self.send_json(400, {"error": "Choose a valid user role"})
                return
            user_id = "user-" + secrets.token_hex(12)
            user = {"_id": user_id, "id": user_id, "name": name.strip(), "email": email.strip(), "normalizedEmail": email.strip().lower(), "active": True, "demo": False, "createdAt": datetime.now(timezone.utc)}
            set_password_fields(user, password)
            try:
                with client.start_session() as session:
                    with session.start_transaction():
                        users_collection.insert_one(user, session=session)
                        user_roles_collection.insert_one({"_id": user_id, "id": user_id, "userId": user_id, "roleId": role["id"]}, session=session)
            except Exception as error:
                if type(error).__name__ == "DuplicateKeyError":
                    self.send_json(409, {"error": "An account already uses that email"})
                else:
                    self.log_error("User creation failed (%s)", type(error).__name__)
                    self.send_json(503, {"error": "Could not create the user"})
                return
            self.send_json(201, {"user": public_user(user)})
            return

        self.send_json(404, {"error": "Not found"})

    def do_PATCH(self):
        path = urlsplit(self.path).path
        if not self.same_origin_request():
            self.send_json(403, {"error": "Cross-origin request rejected"})
            return
        if not path.startswith("/api/users/"):
            self.send_json(404, {"error": "Not found"})
            return
        actor = self.require_super_admin()
        if not actor:
            return
        body = self.request_json()
        if body is None:
            return
        user_id = unquote(path.rsplit("/", 1)[-1])
        target = users_collection.find_one({"id": user_id})
        if not target:
            self.send_json(404, {"error": "User not found"})
            return

        fields = {}
        if "name" in body:
            name = body["name"]
            if not isinstance(name, str) or not 2 <= len(name.strip()) <= 80:
                self.send_json(400, {"error": "Name must be between 2 and 80 characters"})
                return
            fields["name"] = name.strip()
        if "email" in body:
            email = body["email"]
            if not valid_email(email):
                self.send_json(400, {"error": "Enter a valid email address"})
                return
            fields["email"] = email.strip()
            fields["normalizedEmail"] = email.strip().lower()
        if "active" in body:
            if not isinstance(body["active"], bool):
                self.send_json(400, {"error": "Active must be true or false"})
                return
            fields["active"] = body["active"]
        role = None
        if "role" in body:
            role = roles_collection.find_one({"name": body["role"]})
            if not role:
                self.send_json(400, {"error": "Choose a valid user role"})
                return
        if "password" in body and body["password"]:
            password = body["password"]
            if not isinstance(password, str) or len(password) < 12 or len(password) > 128:
                self.send_json(400, {"error": "Password must be between 12 and 128 characters"})
                return
            set_password_fields(fields, password)
            fields["demo"] = False
        if user_id == actor["id"] and (fields.get("active") is False or (role and role["name"] != "Super Admin")):
            self.send_json(400, {"error": "You cannot deactivate or demote your own account"})
            return
        current_role = role_for_user(user_id)
        role_changed = bool(role and (not current_role or role["id"] != current_role["id"]))
        if fields.get("active") is False or role_changed:
            resulting_role = role or current_role
            if resulting_role and resulting_role.get("id") == "super-admin":
                peers = user_roles_collection.find({"roleId": "super-admin", "userId": {"$ne": user_id}})
                other_active_admin = any(users_collection.count_documents({"id": peer["userId"], "active": True, "passwordHash": {"$exists": True}}) for peer in peers)
                if not other_active_admin:
                    self.send_json(400, {"error": "At least one active Super Admin account is required"})
                    return

        try:
            with client.start_session() as session:
                with session.start_transaction():
                    if fields:
                        users_collection.update_one({"id": user_id}, {"$set": fields}, session=session)
                    if role:
                        user_roles_collection.update_one({"userId": user_id}, {"$set": {"roleId": role["id"]}}, upsert=True, session=session)
                    if fields.get("active") is False or role_changed:
                        sessions_collection.delete_many({"userId": user_id}, session=session)
        except Exception as error:
            if type(error).__name__ == "DuplicateKeyError":
                self.send_json(409, {"error": "An account already uses that email"})
            else:
                self.log_error("User update failed (%s)", type(error).__name__)
                self.send_json(503, {"error": "Could not update the user"})
            return
        updated = users_collection.find_one({"id": user_id})
        self.send_json(200, {"user": public_user(updated)})

    def labour_update_is_valid(self, actor, state):
        existing, _ = read_workspace_state()
        if not existing:
            return False
        for field in ("projects", "materials", "issuances", "receipts"):
            if state[field] != existing[field]:
                return False
        prior = {request.get("id"): request for request in existing["requests"]}
        submitted = {request.get("id"): request for request in state["requests"] if isinstance(request, dict)}
        if len(submitted) != len(state["requests"]) or not set(prior).issubset(submitted):
            return False
        if any(submitted[request_id] != request for request_id, request in prior.items()):
            return False
        assigned_projects = {
            project["id"] for project in existing["projects"]
            if actor["name"] in project.get("labour", [])
        }
        active_material_ids = {item["id"] for item in existing["materials"] if item.get("active", True)}
        for request_id, request in submitted.items():
            if request_id in prior:
                continue
            if request.get("status") != "Pending" or request.get("labour") != actor["name"]:
                return False
            if request.get("projectId") not in assigned_projects or not isinstance(request.get("items"), list) or not request["items"]:
                return False
            if any(
                not isinstance(line, dict)
                or line.get("materialId") not in active_material_ids
                or isinstance(line.get("qty"), bool)
                or not isinstance(line.get("qty"), int)
                or line["qty"] < 1
                for line in request["items"]
            ):
                return False
        return len(submitted) > len(prior)

    def do_PUT(self):
        if urlsplit(self.path).path != "/api/state":
            self.send_json(404, {"error": "Not found"})
            return
        if not self.same_origin_request():
            self.send_json(403, {"error": "Cross-origin request rejected"})
            return
        actor = self.require_user()
        if not actor:
            return
        if actor.get("role") not in ("Super Admin", "Admin", "Labour"):
            self.send_json(403, {"error": "This role cannot change workspace data"})
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
            if content_length <= 0 or content_length > 8 * 1024 * 1024:
                self.send_json(413, {"error": "Invalid workspace payload size"})
                return
            body = json.loads(self.rfile.read(content_length))
        except (ValueError, json.JSONDecodeError):
            self.send_json(400, {"error": "Invalid JSON payload"})
            return

        expected = body.get("expectedRevision") if isinstance(body, dict) else None
        state = body.get("state") if isinstance(body, dict) else None
        if isinstance(expected, bool) or not isinstance(expected, int) or expected < 0 or not isinstance(state, dict):
            self.send_json(400, {"error": "Invalid workspace state"})
            return
        if any(not isinstance(state.get(field), list) for field in entity_collections):
            self.send_json(400, {"error": "Workspace collections must be arrays"})
            return
        if actor.get("role") == "Labour" and not self.labour_update_is_valid(actor, state):
            self.send_json(403, {"error": "Labour users can only add requests for their assigned projects"})
            return

        try:
            with client.start_session() as session:
                with session.start_transaction():
                    current = workspace_meta.find_one({"_id": "primary"}, {"revision": 1}, session=session)
                    if current is None or expected != current["revision"]:
                        raise RevisionConflict
                    for field, collection in entity_collections.items():
                        replace_entity_records(collection, state[field], session)
                    result = workspace_meta.update_one(
                        {"_id": "primary", "revision": expected},
                        {
                            "$inc": {"revision": 1},
                            "$set": {"schemaVersion": 2, "updatedAt": datetime.now(timezone.utc)},
                        },
                        session=session,
                    )
                    if result.matched_count != 1:
                        raise RevisionConflict
        except RevisionConflict:
            self.send_json(409, {"error": "Workspace revision changed"})
            return
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
            return
        except Exception as error:
            self.log_error("Workspace save failed (%s)", type(error).__name__)
            self.send_json(503, {"error": "Could not save workspace state"})
            return
        self.send_json(200, {"revision": expected + 1})


if __name__ == "__main__":
    ensure_workspace_collections()
    migrate_legacy_workspace()
    ensure_auth_indexes()
    port = int(os.environ.get("PORT", "5173"))
    server = ThreadingHTTPServer(("127.0.0.1", port), CoatlineHandler)
    print(f"Coatline is running at http://127.0.0.1:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nCoatline server stopped.")
    finally:
        server.server_close()
        client.close()