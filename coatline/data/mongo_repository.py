from datetime import datetime, timezone

from pymongo import MongoClient, ReplaceOne
from pymongo.errors import DuplicateKeyError


ENTITY_COLLECTIONS = {
    "projects": "projects",
    "materials": "warehouse_items",
    "requests": "material_requests",
    "issuances": "material_issues",
    "receipts": "material_receipts",
}

ROLE_DOCUMENTS = [
    {"id": "super-admin", "name": "Super Admin", "permissions": ["workspace.manage", "users.manage", "projects.manage", "warehouse.manage", "requests.review", "reports.view"]},
    {"id": "admin", "name": "Admin", "permissions": ["projects.manage", "warehouse.manage", "requests.review", "reports.view"]},
    {"id": "accountant", "name": "Accountant", "permissions": ["projects.view", "reports.view"]},
    {"id": "labour", "name": "Labour", "permissions": ["assigned_projects.view", "requests.create", "own_requests.view"]},
]

DEMO_USERS = [
    {"id": "demo-meera", "name": "Meera Shah", "email": "meera@coatline.demo", "active": True, "demo": True},
    {"id": "demo-aarav", "name": "Aarav Kumar", "email": "aarav@coatline.demo", "active": True, "demo": True},
    {"id": "demo-nisha", "name": "Nisha Prasad", "email": "nisha@coatline.demo", "active": True, "demo": True},
    {"id": "demo-ravi", "name": "Ravi Kumar", "email": "ravi@coatline.demo", "active": True, "demo": True},
    {"id": "demo-suresh", "name": "Suresh N.", "email": "suresh@coatline.demo", "active": True, "demo": True},
    {"id": "demo-manoj", "name": "Manoj P.", "email": "manoj@coatline.demo", "active": True, "demo": True},
]

DEMO_USER_ROLES = [
    {"id": "demo-meera-super-admin", "userId": "demo-meera", "roleId": "super-admin"},
    {"id": "demo-aarav-admin", "userId": "demo-aarav", "roleId": "admin"},
    {"id": "demo-nisha-accountant", "userId": "demo-nisha", "roleId": "accountant"},
    {"id": "demo-ravi-labour", "userId": "demo-ravi", "roleId": "labour"},
    {"id": "demo-suresh-labour", "userId": "demo-suresh", "roleId": "labour"},
    {"id": "demo-manoj-labour", "userId": "demo-manoj", "roleId": "labour"},
]


class RevisionConflict(Exception):
    """Raised when a workspace save is based on a stale revision."""


class MongoRepository:
    def __init__(self, uri):
        self.client = MongoClient(uri, serverSelectionTimeoutMS=7000, appname="Coatline")
        self.client.admin.command("ping")
        self.database = self.client.get_default_database(default="coatline")
        self.meta = self.database.get_collection("workspace_meta")
        self.entities = {
            key: self.database.get_collection(name)
            for key, name in ENTITY_COLLECTIONS.items()
        }
        self.legacy_workspace = self.database.get_collection("workspace_state")
        self.users = self.database.get_collection("users")
        self.roles = self.database.get_collection("roles")
        self.user_roles = self.database.get_collection("user_roles")
        self.sessions = self.database.get_collection("sessions")
        self.system_config = self.database.get_collection("system_config")

    def initialize(self):
        self.ensure_collections()
        self.migrate_legacy_workspace()
        self.seed_reference_data()
        self.ensure_auth_indexes()

    def ensure_collections(self):
        existing = set(self.database.list_collection_names())
        names = ["workspace_meta", *ENTITY_COLLECTIONS.values(), "users", "roles", "user_roles", "sessions", "system_config"]
        for name in names:
            if name not in existing:
                self.database.create_collection(name)
                existing.add(name)

    def seed_reference_data(self):
        self._seed_collection(self.roles, ROLE_DOCUMENTS)
        self._seed_collection(self.users, DEMO_USERS)
        self._seed_collection(self.user_roles, DEMO_USER_ROLES)

    @staticmethod
    def _seed_collection(collection, records):
        if collection.count_documents({}) == 0:
            collection.insert_many([{**record, "_id": record["id"]} for record in records])

    def ensure_auth_indexes(self):
        for user in self.users.find({"normalizedEmail": {"$exists": False}}, {"id": 1, "email": 1}):
            if user.get("email"):
                self.users.update_one(
                    {"_id": user["_id"]},
                    {"$set": {"normalizedEmail": user["email"].strip().lower()}},
                )
        self.users.create_index("normalizedEmail", unique=True, sparse=True)
        self.user_roles.create_index("userId", unique=True)
        self.sessions.create_index("expiresAt", expireAfterSeconds=0)
        has_credentials = self.users.count_documents({"passwordHash": {"$exists": True}}) > 0
        self.system_config.update_one(
            {"_id": "bootstrap"},
            {"$setOnInsert": {"completed": has_credentials}},
            upsert=True,
        )
        if has_credentials:
            self.system_config.update_one({"_id": "bootstrap"}, {"$set": {"completed": True}})

    def migrate_legacy_workspace(self):
        metadata = self.meta.find_one({"_id": "primary"})
        if metadata and metadata.get("schemaVersion", 0) >= 2:
            return
        legacy = self.legacy_workspace.find_one({"_id": "primary"})
        old_state = legacy.get("state", {}) if legacy else {}
        if legacy and not isinstance(old_state, dict):
            raise RuntimeError("The legacy workspace snapshot is invalid; it was left unchanged")

        with self.client.start_session() as session:
            with session.start_transaction():
                for field, collection in self.entities.items():
                    records = old_state.get(field, [])
                    if not isinstance(records, list):
                        raise RuntimeError(f"Legacy workspace field {field} is not an array")
                    self._replace_entity_records(collection, records, session)
                self.meta.replace_one(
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
        if legacy and "workspace_state_legacy_backup" not in self.database.list_collection_names():
            self.legacy_workspace.rename("workspace_state_legacy_backup")

    @staticmethod
    def _replace_entity_records(collection, records, session):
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

    def read_workspace(self):
        metadata = self.meta.find_one({"_id": "primary"})
        if metadata is None:
            return None, 0
        state = {
            field: list(collection.find({}, {"_id": 0}).sort("id", 1))
            for field, collection in self.entities.items()
        }
        if metadata["revision"] == 0 and not any(state.values()):
            return None, 0
        return state, metadata["revision"]

    def save_workspace(self, expected_revision, state):
        next_revision = expected_revision + 1
        with self.client.start_session() as session:
            with session.start_transaction():
                current = self.meta.find_one({"_id": "primary"}, {"revision": 1}, session=session)
                if current is None or expected_revision != current["revision"]:
                    raise RevisionConflict
                for field, collection in self.entities.items():
                    self._replace_entity_records(collection, state[field], session)
                result = self.meta.update_one(
                    {"_id": "primary", "revision": expected_revision},
                    {"$inc": {"revision": 1}, "$set": {"schemaVersion": 2, "updatedAt": datetime.now(timezone.utc)}},
                    session=session,
                )
                if result.matched_count != 1:
                    raise RevisionConflict
        return next_revision

    def get_bootstrap(self):
        return self.system_config.find_one({"_id": "bootstrap"})

    def get_user(self, user_id, active_only=False):
        query = {"id": user_id}
        if active_only:
            query["active"] = True
        return self.users.find_one(query)

    def get_user_by_email(self, normalized_email):
        return self.users.find_one({"normalizedEmail": normalized_email, "active": True})

    def get_role_for_user(self, user_id):
        assignment = self.user_roles.find_one({"userId": user_id})
        return self.roles.find_one({"id": assignment.get("roleId")}) if assignment else None

    def get_role(self, role_name):
        return self.roles.find_one({"name": role_name})

    def list_users(self):
        return list(self.users.find({}, {"_id": 0, "passwordHash": 0, "passwordSalt": 0, "normalizedEmail": 0}).sort("name", 1))

    def list_users_by_role(self, role_id):
        assignments = self.user_roles.find({"roleId": role_id}, {"userId": 1})
        return [
            user for assignment in assignments
            if (user := self.get_user(assignment["userId"], active_only=True)) is not None
        ]

    def get_session_user(self, token_hash, now):
        session = self.sessions.find_one({"_id": token_hash, "expiresAt": {"$gt": now}})
        if not session:
            return None
        user = self.get_user(session["userId"], active_only=True)
        if user:
            user["role"] = self.get_role_for_user(user["id"])
        return user

    def create_session(self, token_hash, user_id, expires_at, created_at):
        self.sessions.insert_one({"_id": token_hash, "userId": user_id, "expiresAt": expires_at, "createdAt": created_at})

    def delete_session(self, token_hash):
        self.sessions.delete_one({"_id": token_hash})

    def delete_user_sessions(self, user_id):
        self.sessions.delete_many({"userId": user_id})

    def complete_bootstrap(self, user):
        user_id = user["id"]
        with self.client.start_session() as session:
            with session.start_transaction():
                result = self.system_config.update_one(
                    {"_id": "bootstrap", "completed": False},
                    {"$set": {"completed": True, "ownerId": user_id}},
                    session=session,
                )
                if result.matched_count != 1:
                    return False
                self.users.insert_one(user, session=session)
                self.user_roles.insert_one({"_id": user_id, "id": user_id, "userId": user_id, "roleId": "super-admin"}, session=session)
        return True

    def create_user(self, user, role_id):
        user_id = user["id"]
        with self.client.start_session() as session:
            with session.start_transaction():
                self.users.insert_one(user, session=session)
                self.user_roles.insert_one({"_id": user_id, "id": user_id, "userId": user_id, "roleId": role_id}, session=session)
        return self.get_user(user_id)

    def count_other_active_super_admins(self, user_id):
        peers = self.user_roles.find({"roleId": "super-admin", "userId": {"$ne": user_id}}, {"userId": 1})
        return sum(
            self.users.count_documents({"id": peer["userId"], "active": True, "passwordHash": {"$exists": True}})
            for peer in peers
        )

    def update_user(self, user_id, fields, role_id=None, revoke_sessions=False):
        with self.client.start_session() as session:
            with session.start_transaction():
                if fields:
                    self.users.update_one({"id": user_id}, {"$set": fields}, session=session)
                if role_id:
                    self.user_roles.update_one({"userId": user_id}, {"$set": {"roleId": role_id}}, upsert=True, session=session)
                if revoke_sessions:
                    self.sessions.delete_many({"userId": user_id}, session=session)
        return self.get_user(user_id)

    def close(self):
        self.client.close()