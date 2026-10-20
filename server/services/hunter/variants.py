"""Resume experiments: which master a tailoring run uses (R106).

`applications._master_for` asks `pick_master` only when the request named no
master and the application's search has no `master_document_id`, and falls
back to the active master when it returns None - so the user's own choice and
a search's override always win over an experiment.
"""

from typing import Optional

from sqlalchemy.ext.asyncio import AsyncSession

from server.models.hunter import HunterApplication, HunterDocument
from server.models.user import User


async def pick_master(db: AsyncSession, user: User, application: HunterApplication) -> Optional[HunterDocument]:
    """The variant of the user's active experiment this application gets, or
    None to use the active master.

    A stub until R106 lands: balanced, deterministic assignment (fewest assigned
    applications, ties to the lowest `sha256(f"{application_id}:{document_id}")`),
    setting `applications.resume_experiment_id`.
    """
    return None
