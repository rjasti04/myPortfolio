"""`/api/hunter/ai-keys*` - a Hunter user's own Bedrock API keys (ADR-030).

Every route on `router` requires `require_hunter`, set once on the router
like every Hunter router, and `main.py` mounts it under `/api` and at the root.
Adding a key also needs a fresh step-up (`require_step_up("ai_key")`): a
stolen bearer token must not be able to route the user's resumes to an
attacker's AWS account. Switching, testing and deleting the user's own keys
cannot exfiltrate anything, so they need none.

Every response is `no-store`, and every query is scoped to the caller: another
user's key id is a 404. No response carries the key, and a validation refusal
never echoes the request (`_NoEchoRoute`), since the request may hold it.
"""

from typing import Callable
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from sqlalchemy.ext.asyncio import AsyncSession

from server.auth.dependencies import require_permission
from server.auth.permissions import Permission
from server.db.database import get_db
from server.models.user import User
from server.schemas.hunter_ai import AIKeyActiveIn, AIKeyIn, AIKeyOut, AIKeysOut
from server.services.hunter import ai_keys as ai_keys_service
from server.services.hunter.step_up import require_step_up


class _NoEchoRoute(APIRoute):
    """FastAPI's 422 lists each failing value as `input`; for `api_key` that is
    the key itself. Drop `input` and `ctx` from every error on this router."""

    def get_route_handler(self) -> Callable:
        handler = super().get_route_handler()

        async def no_echo_handler(request: Request) -> Response:
            try:
                return await handler(request)
            except RequestValidationError as exc:
                raise RequestValidationError(
                    [{k: v for k, v in error.items() if k not in ("input", "ctx")} for error in exc.errors()]
                ) from None

        return no_echo_handler


# The Hunter permission (ADR-037). `require_permission` is cached, so this is
# the same dependency object in every Hunter router and in `require_step_up`.
require_hunter = require_permission(Permission.HUNTER)
router = APIRouter(
    prefix="/hunter", tags=["Hunter"], dependencies=[Depends(require_hunter)], route_class=_NoEchoRoute
)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"


@router.get("/ai-keys", response_model=AIKeysOut)
async def list_ai_keys(response: Response, user: User = Depends(require_hunter), db: AsyncSession = Depends(get_db)):
    _no_store(response)
    return await ai_keys_service.list_keys(db, user)


@router.post("/ai-keys", response_model=AIKeyOut, status_code=status.HTTP_201_CREATED)
async def create_ai_key(
    data: AIKeyIn,
    request: Request,
    response: Response,
    user: User = Depends(require_step_up("ai_key")),
    db: AsyncSession = Depends(get_db),
):
    _no_store(response)
    return await ai_keys_service.create(db, user, data, request)


@router.put("/ai-keys/active", response_model=AIKeysOut)
async def set_active_ai_key(
    data: AIKeyActiveIn,
    request: Request,
    response: Response,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    _no_store(response)
    return await ai_keys_service.activate(db, user, data.key_id, request)


@router.post("/ai-keys/{key_id}/test", response_model=AIKeyOut)
async def test_ai_key(
    key_id: UUID,
    request: Request,
    response: Response,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    _no_store(response)
    return await ai_keys_service.test(db, user, key_id, request)


@router.delete("/ai-keys/{key_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_ai_key(
    key_id: UUID,
    request: Request,
    user: User = Depends(require_hunter),
    db: AsyncSession = Depends(get_db),
):
    await ai_keys_service.delete(db, user, key_id, request)
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "no-store", "Pragma": "no-cache"})
