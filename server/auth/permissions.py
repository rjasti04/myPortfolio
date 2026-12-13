"""The five permissions a superuser can hold (ADR-037).

A superuser is no longer "staff with everything": the admin grants an explicit
set drawn from these five, and every guard, background job and page gate asks
for the one it needs. The order of the enum is the canonical order - lists
returned by the API, the admin UI and `permissions_of` all follow it.

Pure data, with no import of the ORM, so the migration test, the schemas and
the dependencies can all use it without a cycle.
"""
from enum import StrEnum


class Permission(StrEnum):
    OWNER_ANALYTICS = "owner_analytics"
    CLIENT_ERRORS = "client_errors"
    VISITOR_IPS = "visitor_ips"
    HUNTER = "hunter"
    QUANT = "quant"


# Each permission's boolean column on `users`. A CHECK
# (`ck_users_superuser_permissions`) ties them to `superuser_granted_at`: a
# superuser holds at least one, anyone else holds none.
PERMISSION_COLUMNS: dict[Permission, str] = {
    Permission.OWNER_ANALYTICS: "perm_owner_analytics",
    Permission.CLIENT_ERRORS: "perm_client_errors",
    Permission.VISITOR_IPS: "perm_visitor_ips",
    Permission.HUNTER: "perm_hunter",
    Permission.QUANT: "perm_quant",
}

# The permissions that open something on `/admin` itself. Hunter and Quant
# live on their own pages, so a superuser holding only those has no admin tab.
ADMIN_PAGE_PERMISSIONS: frozenset[Permission] = frozenset(
    {Permission.OWNER_ANALYTICS, Permission.CLIENT_ERRORS, Permission.VISITOR_IPS}
)
