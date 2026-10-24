from django.core.cache import cache
from rest_framework.exceptions import PermissionDenied
from rest_framework_simplejwt.authentication import JWTAuthentication

from api.modules import API_PREFIX_TO_MODULE, resolve_module_state

CACHE_TTL = 60


def disabled_module_keys(branch_id):
    ck = f"modules:disabled:{branch_id or 'group'}"
    keys = cache.get(ck)
    if keys is None:
        branch = None
        if branch_id:
            from branches.models import Branch  # lazy
            branch = Branch.objects.filter(pk=branch_id).first()
        keys = {k for k, on in resolve_module_state(branch).items() if not on}
        cache.set(ck, keys, CACHE_TTL)
    return keys


class ModuleAwareJWTAuthentication(JWTAuthentication):
    def authenticate(self, request):
        result = super().authenticate(request)
        if result is None:
            return None
        user, token = result

        # Strip "/api/" and take the first segment, e.g. "mortuary-admissions"
        parts = request.path.strip("/").split("/")
        if parts and parts[0] == "api":
            parts = parts[1:]
        module_key = API_PREFIX_TO_MODULE.get(parts[0]) if parts else None
        if not module_key:
            return result

        # Group Admin may be viewing a specific branch via the header
        branch_id = user.branch_id
        if user.role == "GROUP_ADMIN":
            branch_id = request.META.get("HTTP_X_BRANCH_CONTEXT") or None

        if module_key in disabled_module_keys(branch_id):
            raise PermissionDenied("This module is not enabled for your facility.")
        return result