# api/module_views.py
from django.core.cache import cache
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated, BasePermission
from rest_framework.exceptions import PermissionDenied

from api.models import ModuleSetting, Role
from api.modules import MODULES, MODULE_KEYS, MODULE_BY_KEY, resolve_module_state


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def get_current_branch(request):
    """Group Admin: branch chosen via X-Branch-Context (None = group-wide).
    Everyone else: their own branch."""
    from branches.models import Branch

    if request.user.role == Role.GROUP_ADMIN:
        bid = request.META.get("HTTP_X_BRANCH_CONTEXT")
        return Branch.objects.filter(pk=bid).first() if bid else None
    return request.user.branch


def resolve_module_state(branch):
    """Return {module_key: bool}. Group default first, branch override on top.
    No row for a module means it is enabled."""
    state = {m["key"]: True for m in MODULES}

    for r in ModuleSetting.objects.filter(branch__isnull=True):
        if r.module_key in state:
            state[r.module_key] = r.is_enabled

    if branch:
        for r in ModuleSetting.objects.filter(branch=branch):
            if r.module_key in state:
                state[r.module_key] = r.is_enabled

    return state


def clear_module_cache(branch_id):
    """Invalidate the per-branch cache used by ModuleAwareJWTAuthentication.
    A group-wide change (branch_id is None) affects every branch."""
    if branch_id:
        cache.delete(f"modules:disabled:{branch_id}")
        return

    from branches.models import Branch

    keys = ["modules:disabled:group"] + [
        f"modules:disabled:{b}" for b in Branch.objects.values_list("id", flat=True)
    ]
    cache.delete_many(keys)


# ---------------------------------------------------------------------------
# Permissions
# ---------------------------------------------------------------------------
class CanManageModules(BasePermission):
    def has_permission(self, request, view):
        return request.user.is_authenticated and request.user.role in (
            Role.GROUP_ADMIN,
            Role.SUPER_ADMIN,
        )


# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------
class ModuleSettingsView(APIView):
    """GET: current on/off state for a branch (or the group default).
    PUT: save it."""
    permission_classes = [IsAuthenticated, CanManageModules]

    def get(self, request):
        from branches.models import Branch

        is_group = request.user.role == Role.GROUP_ADMIN
        branch_id = request.query_params.get("branch") if is_group else request.user.branch_id

        branch = Branch.objects.filter(pk=branch_id).first() if branch_id else None
        state = resolve_module_state(branch)

        return Response({
            "branch": str(branch.id) if branch else None,
            "modules": [{**m, "is_enabled": state[m["key"]]} for m in MODULES],
        })

    def put(self, request):
        is_group = request.user.role == Role.GROUP_ADMIN

        if is_group:
            branch_id = request.data.get("branch") or None   # None = group-wide default
        else:
            branch_id = request.user.branch_id               # branch admins: own branch only
            if not branch_id:
                raise PermissionDenied("Your account has no branch.")

        modules = request.data.get("modules", {})
        if not isinstance(modules, dict):
            return Response({"errors": "modules must be an object of {key: boolean}"}, status=400)

        unknown = set(modules) - MODULE_KEYS
        if unknown:
            return Response({"errors": f"Unknown modules: {sorted(unknown)}"}, status=400)

        for key, enabled in modules.items():
            ModuleSetting.objects.update_or_create(
                branch_id=branch_id,
                module_key=key,
                defaults={"is_enabled": bool(enabled), "updated_by": request.user},
            )

        clear_module_cache(branch_id)
        return Response({"success": True})


class EnabledModulesView(APIView):
    """Any logged-in user: which modules/URL prefixes are switched off for
    the branch they're working in. Used by the sidebar, search and route guard."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        state = resolve_module_state(get_current_branch(request))
        disabled = [k for k, on in state.items() if not on]
        paths = [p for k in disabled for p in MODULE_BY_KEY[k]["paths"]]
        return Response({"disabled_modules": disabled, "disabled_paths": paths})