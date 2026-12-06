import os
from http.server import ThreadingHTTPServer
from pathlib import Path

from dotenv import load_dotenv

from coatline.data.mongo_repository import MongoRepository
from coatline.presentation.http_handler import build_handler
from coatline.services.auth_service import AuthService
from coatline.services.workspace_service import WorkspaceService


ROOT = Path(__file__).resolve().parent


def build_application():
    load_dotenv(ROOT / ".env")
    mongo_uri = os.environ.get("MONGODB_URI", "").strip()
    if not mongo_uri:
        raise RuntimeError("MONGODB_URI is missing. Set it in the local .env file.")
    repository = MongoRepository(mongo_uri)
    repository.initialize()
    auth_service = AuthService(repository)
    workspace_service = WorkspaceService(repository)
    handler = build_handler(repository, auth_service, workspace_service, ROOT)
    port = int(os.environ.get("PORT", "5173"))
    return repository, ThreadingHTTPServer(("127.0.0.1", port), handler)


def main():
    try:
        repository, http_server = build_application()
    except Exception as error:
        raise SystemExit(
            "Coatline startup failed "
            f"({type(error).__name__}). Check MONGODB_URI, network access, and the Atlas IP allowlist."
        ) from None

    print(f"Coatline is running at http://127.0.0.1:{http_server.server_address[1]}")
    try:
        http_server.serve_forever()
    except KeyboardInterrupt:
        print("\nCoatline server stopped.")
    finally:
        http_server.server_close()
        repository.close()


if __name__ == "__main__":
    main()