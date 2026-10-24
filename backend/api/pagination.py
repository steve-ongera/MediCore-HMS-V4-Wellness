# api/pagination.py
from rest_framework.pagination import PageNumberPagination


class StandardResultsSetPagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = "page_size"
    max_page_size = 200  # cap so nobody can request page_size=100000


class AllOrPaginated(StandardResultsSetPagination):
    """
    Paginates like the standard class, but returns a plain array of every
    row when the request includes ?all=true. Use for dropdown/lookup lists.
    """

    def paginate_queryset(self, queryset, request, view=None):
        if request.query_params.get("all", "").lower() in ("1", "true", "yes"):
            return None  # skip pagination, view returns a plain list
        return super().paginate_queryset(queryset, request, view)