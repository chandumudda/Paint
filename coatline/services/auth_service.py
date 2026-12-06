import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta, timezone

from pymongo.errors import DuplicateKeyError


PASSWORD_ITERATIONS = 310_000
SESSION_LIFETIME = timedelta(hours=12)


class AuthError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


class AuthService:
    def __init__(self, repository):
        self.repository = repository

    @staticmethod
    def _valid_email(value):
        return isinstance(value, str) and len(value) <= 254 and re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value.strip()) is not None

    @staticmethod
    def _password_digest(password, salt):
        return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS)

    def _set_password(self, user, password):
        salt = secrets.token_bytes(16)
        user["passwordSalt"] = salt.hex()
        user["passwordHash"] = self._password_digest(password, salt).hex()

    @staticmethod
    def _validate_password(password):
        if not isinstance(password, str) or len(password) < 12 or len(password) > 128:
            raise AuthError(400, "Password must be between 12 and 128 characters")

    def _public_user(self, user):
        if not user:
            return None
        role = user.get("role") or self.repository.get_role_for_user(user["id"])
        if not role:
            return None
        role_name = role.get("name") if isinstance(role, dict) else role
        return {
            "id": user["id"],
            "name": user.get("name", ""),
            "email": user.get("email", ""),
            "role": role_name,
            "active": user.get("active", True),
            "demo": user.get("demo", False),
        }

    def bootstrap_status(self):
        bootstrap = self.repository.get_bootstrap() or {}
        return not bootstrap.get("completed", False)

    def _new_session(self, user):
        token = secrets.token_urlsafe(32)
        now = datetime.now(timezone.utc)
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        self.repository.create_session(token_hash, user["id"], now + SESSION_LIFETIME, now)
        return token

    def current_user(self, token):
        if not token:
            return None
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        user = self.repository.get_session_user(token_hash, datetime.now(timezone.utc))
        return self._public_user(user)

    def setup(self, body):
        if not self.bootstrap_status():
            raise AuthError(409, "Initial setup is already complete")
        name, email, password = body.get("name"), body.get("email"), body.get("password")
        if not isinstance(name, str) or not 2 <= len(name.strip()) <= 80 or not self._valid_email(email):
            raise AuthError(400, "Enter a name and a valid email address")
        self._validate_password(password)
        user_id = "user-" + secrets.token_hex(12)
        user = {
            "_id": user_id,
            "id": user_id,
            "name": name.strip(),
            "email": email.strip(),
            "normalizedEmail": email.strip().lower(),
            "active": True,
            "demo": False,
            "createdAt": datetime.now(timezone.utc),
        }
        self._set_password(user, password)
        try:
            if not self.repository.complete_bootstrap(user):
                raise AuthError(409, "Initial setup is already complete")
        except DuplicateKeyError:
            raise AuthError(409, "An account already uses that email") from None
        return self._public_user({**user, "role": "Super Admin"}), self._new_session({**user, "role": "Super Admin"})

    def login(self, body):
        email, password = body.get("email", ""), body.get("password", "")
        if not self._valid_email(email) or not isinstance(password, str):
            raise AuthError(400, "Enter a valid email and password")
        user = self.repository.get_user_by_email(email.strip().lower())
        if not user or not user.get("passwordHash"):
            raise AuthError(401, "Email or password is incorrect")
        try:
            supplied = self._password_digest(password, bytes.fromhex(user["passwordSalt"])).hex()
        except (KeyError, ValueError):
            raise AuthError(401, "Email or password is incorrect") from None
        if not hmac.compare_digest(supplied, user["passwordHash"]):
            raise AuthError(401, "Email or password is incorrect")
        role = self.repository.get_role_for_user(user["id"])
        if not role:
            raise AuthError(401, "Email or password is incorrect")
        user["role"] = role
        return self._public_user(user), self._new_session(user)

    def logout(self, token):
        if token:
            self.repository.delete_session(hashlib.sha256(token.encode("utf-8")).hexdigest())

    def list_users(self, actor):
        self._require_super_admin(actor)
        users = self.repository.list_users()
        return [person for user in users if (person := self._public_user(user))]

    @staticmethod
    def _require_super_admin(actor):
        if not actor or actor.get("role") != "Super Admin":
            raise AuthError(403, "Super Admin access required")

    def list_labour(self, actor):
        if not actor:
            raise AuthError(401, "Sign in required")
        return [person for user in self.repository.list_users_by_role("labour") if (person := self._public_user(user))]

    def create_user(self, actor, body):
        self._require_super_admin(actor)
        name, email, role_name, password = body.get("name"), body.get("email"), body.get("role"), body.get("password")
        if not isinstance(name, str) or not 2 <= len(name.strip()) <= 80 or not self._valid_email(email):
            raise AuthError(400, "Enter a name and a valid email address")
        self._validate_password(password)
        role = self.repository.get_role(role_name)
        if not role:
            raise AuthError(400, "Choose a valid user role")
        user_id = "user-" + secrets.token_hex(12)
        user = {
            "_id": user_id,
            "id": user_id,
            "name": name.strip(),
            "email": email.strip(),
            "normalizedEmail": email.strip().lower(),
            "active": True,
            "demo": False,
            "createdAt": datetime.now(timezone.utc),
        }
        self._set_password(user, password)
        try:
            created = self.repository.create_user(user, role["id"])
        except DuplicateKeyError:
            raise AuthError(409, "An account already uses that email") from None
        created["role"] = role
        return self._public_user(created)

    def update_user(self, actor, user_id, body):
        self._require_super_admin(actor)
        target = self.repository.get_user(user_id)
        if not target:
            raise AuthError(404, "User not found")

        fields = {}
        if "name" in body:
            name = body["name"]
            if not isinstance(name, str) or not 2 <= len(name.strip()) <= 80:
                raise AuthError(400, "Name must be between 2 and 80 characters")
            fields["name"] = name.strip()
        if "email" in body:
            email = body["email"]
            if not self._valid_email(email):
                raise AuthError(400, "Enter a valid email address")
            fields["email"] = email.strip()
            fields["normalizedEmail"] = email.strip().lower()
        if "active" in body:
            if not isinstance(body["active"], bool):
                raise AuthError(400, "Active must be true or false")
            fields["active"] = body["active"]

        role = self.repository.get_role(body["role"]) if "role" in body else None
        if "role" in body and not role:
            raise AuthError(400, "Choose a valid user role")
        if body.get("password"):
            self._validate_password(body["password"])
            self._set_password(fields, body["password"])
            fields["demo"] = False

        if user_id == actor["id"] and (fields.get("active") is False or (role and role["name"] != "Super Admin")):
            raise AuthError(400, "You cannot deactivate or demote your own account")

        current_role = self.repository.get_role_for_user(user_id)
        role_changed = bool(role and (not current_role or role["id"] != current_role["id"]))
        revoke_sessions = fields.get("active") is False or role_changed or "passwordHash" in fields
        resulting_role = role or current_role
        removing_last_super_admin = (
            current_role
            and current_role["id"] == "super-admin"
            and (fields.get("active") is False or (role_changed and resulting_role["id"] != "super-admin"))
        )
        if removing_last_super_admin:
            if self.repository.count_other_active_super_admins(user_id) == 0:
                raise AuthError(400, "At least one active Super Admin account is required")
        try:
            updated = self.repository.update_user(user_id, fields, role["id"] if role else None, revoke_sessions)
        except DuplicateKeyError:
            raise AuthError(409, "An account already uses that email") from None
        updated["role"] = role or current_role
        return self._public_user(updated)