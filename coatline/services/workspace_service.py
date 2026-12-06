from ..data.mongo_repository import RevisionConflict
from .auth_service import AuthError


class WorkspaceService:
    def __init__(self, repository):
        self.repository = repository

    def load_for_user(self, user):
        state, revision = self.repository.read_workspace()
        if state:
            state["role"] = user.get("role", "Labour")
        return state, revision

    def save_for_user(self, user, expected_revision, state):
        if user.get("role") not in ("Super Admin", "Admin", "Labour"):
            raise AuthError(403, "This role cannot change workspace data")
        required = ("projects", "materials", "requests", "issuances", "receipts")
        if isinstance(expected_revision, bool) or not isinstance(expected_revision, int) or expected_revision < 0 or not isinstance(state, dict):
            raise AuthError(400, "Invalid workspace state")
        if any(not isinstance(state.get(field), list) for field in required):
            raise AuthError(400, "Workspace collections must be arrays")
        if user.get("role") == "Labour" and not self._labour_update_is_valid(user, state):
            raise AuthError(403, "Labour users can only add requests for their assigned projects")
        return self.repository.save_workspace(expected_revision, state)

    def _labour_update_is_valid(self, actor, state):
        existing, _ = self.repository.read_workspace()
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