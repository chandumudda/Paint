import json
from datetime import timedelta
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler
from pathlib import Path
from urllib.parse import unquote, urlsplit

from ..data.mongo_repository import RevisionConflict
from ..services.auth_service import AuthError, SESSION_LIFETIME


SESSION_COOKIE = "coatline_session"
STATIC_ASSETS = {
    "/": "index.html",
    "/index.html": "index.html",
    "/styles.css": "styles.css",
    "/app.js": "app.js",
}


def build_handler(repository, auth_service, workspace_service, static_root):
    class CoatlineHandler(SimpleHTTPRequestHandler):
        server_version = "Coatline/1.0"

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(static_root), **kwargs)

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

        def request_json(self, maximum_size=64 * 1024):
            try:
                content_length = int(self.headers.get("Content-Length", "0"))
                if content_length <= 0 or content_length > maximum_size:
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

        def session_token(self):
            cookies = SimpleCookie()
            try:
                cookies.load(self.headers.get("Cookie", ""))
            except Exception:
                return None
            cookie = cookies.get(SESSION_COOKIE)
            return cookie.value if cookie else None

        def current_user(self):
            return auth_service.current_user(self.session_token())

        def require_user(self):
            user = self.current_user()
            if not user:
                self.send_json(401, {"error": "Sign in required"})
            return user

        def require_super_admin(self):
            user = self.require_user()
            if user and user.get("role") != "Super Admin":
                self.send_json(403, {"error": "Super Admin access required"})
                return None
            return user

        @staticmethod
        def session_cookie(token, max_age):
            return f"{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}"

        def respond_error(self, error):
            if isinstance(error, AuthError):
                self.send_json(error.status, {"error": error.message})
            elif isinstance(error, RevisionConflict):
                self.send_json(409, {"error": "Workspace revision changed"})
            elif isinstance(error, ValueError):
                self.send_json(400, {"error": str(error)})
            else:
                self.log_error("Request failed (%s)", type(error).__name__)
                self.send_json(503, {"error": "The request could not be completed"})

        def send_login(self, result):
            user, token = result
            self.send_json(
                200,
                {"user": user},
                {"Set-Cookie": self.session_cookie(token, int(SESSION_LIFETIME.total_seconds()))},
            )

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == "/api/auth/session":
                user = self.current_user()
                if user:
                    self.send_json(200, {"authenticated": True, "user": user})
                else:
                    self.send_json(200, {"authenticated": False, "setupRequired": auth_service.bootstrap_status()})
                return
            if path == "/api/users":
                actor = self.require_super_admin()
                if not actor:
                    return
                try:
                    self.send_json(200, {"users": auth_service.list_users(actor)})
                except Exception as error:
                    self.respond_error(error)
                return
            if path == "/api/directory/labour":
                actor = self.require_user()
                if not actor:
                    return
                try:
                    self.send_json(200, {"users": auth_service.list_labour(actor)})
                except Exception as error:
                    self.respond_error(error)
                return
            if path == "/api/state":
                actor = self.require_user()
                if not actor:
                    return
                try:
                    state, revision = workspace_service.load_for_user(actor)
                    self.send_json(200, {"state": state, "revision": revision})
                except Exception as error:
                    self.respond_error(error)
                return
            if path == "/api/health":
                self.send_json(200, {"ok": True})
                return
            if path not in STATIC_ASSETS:
                self.send_json(404, {"error": "Not found"})
                return
            self.path = "/" + STATIC_ASSETS[path]
            super().do_GET()

        def do_POST(self):
            path = urlsplit(self.path).path
            if not self.same_origin_request():
                self.send_json(403, {"error": "Cross-origin request rejected"})
                return
            if path == "/api/auth/logout":
                auth_service.logout(self.session_token())
                self.send_json(200, {"ok": True}, {"Set-Cookie": self.session_cookie("", 0)})
                return
            body = self.request_json()
            if body is None:
                return
            try:
                if path == "/api/auth/login":
                    self.send_login(auth_service.login(body))
                    return
                if path == "/api/auth/setup":
                    self.send_login(auth_service.setup(body))
                    return
                if path == "/api/users":
                    actor = self.require_super_admin()
                    if not actor:
                        return
                    user = auth_service.create_user(actor, body)
                    self.send_json(201, {"user": user})
                    return
            except Exception as error:
                self.respond_error(error)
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
            try:
                self.send_json(200, {"user": auth_service.update_user(actor, user_id, body)})
            except Exception as error:
                self.respond_error(error)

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
            body = self.request_json(maximum_size=8 * 1024 * 1024)
            if body is None:
                return
            try:
                revision = workspace_service.save_for_user(actor, body.get("expectedRevision"), body.get("state"))
                self.send_json(200, {"revision": revision})
            except Exception as error:
                self.respond_error(error)

    return CoatlineHandler