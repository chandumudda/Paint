# Coatline

Paint contractor project, warehouse, labour-request, and reporting app.

## Architecture

- `coatline/presentation/http_handler.py` handles HTTP routes, cookies, request validation, and responses.
- `coatline/services/` contains authentication, user-management, authorization, and workspace rules.
- `coatline/data/mongo_repository.py` owns MongoDB collections, migration, and transactional persistence.
- `server.py` is the composition root that configures and starts the layers.

## Run locally

1. Make sure `.env` contains `MONGODB_URI` with a MongoDB connection string. Keep this value private; `.env` is ignored by Git.
2. Create and activate a virtual environment:

	```sh
	python3 -m venv .venv
	source .venv/bin/activate
	```

3. Install dependencies and start the app:

	```sh
	pip install -r requirements.txt
	python server.py
	```

4. Open http://127.0.0.1:5173.

The database selected by the URI (or `coatline` if the URI has no database name) stores projects, warehouse items, material requests, material issues, and material receipts as individual documents in their own collections. Users, role definitions, and user-role assignments are also stored separately. `workspace_meta` contains only the shared revision and schema version. Multi-collection updates use MongoDB transactions, so use Atlas or another replica-set/sharded deployment.

On first startup, existing data in `workspace_state` is migrated into these collections. The original document is preserved as `workspace_state_legacy_backup`. Existing browser-local data is imported only if the MongoDB workspace has no state.

On first visit, create the initial Super Admin account. That account can create users, assign roles, reset passwords, and deactivate or restore accounts from User management. Passwords are stored as salted PBKDF2 hashes; sessions use HttpOnly, SameSite cookies and expire after 12 hours. The `sessions` collection stores hashed session tokens.

The server binds to loopback only. Authentication and role checks are enforced by the API, but the app is still a local prototype without production deployment hardening, HTTPS, password recovery, or audit logging. Do not expose it to a network until those requirements are addressed.
