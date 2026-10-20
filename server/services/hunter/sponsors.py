"""H-1B / LCA sponsor data (R116-R118).

Importable without side effects: the operator CLI (`python -m
server.services.hunter.sponsors import ...`, R116) will run only under a
`__main__` guard, and the search filter below is what `postings.ingest_discovered`
calls for a search with `require_sponsor`.
"""

from typing import Optional

from sqlalchemy.ext.asyncio import AsyncSession


async def filter_reason(db: AsyncSession, company_key: Optional[str]) -> Optional[str]:
    """The block reason for a discovered posting whose company has no sponsor
    record, or None to keep it.

    A stub until R118 lands: with sponsor data loaded, a company with no
    `exact` or `likely` match gives `sponsor_unknown`; with no data loaded the
    filter does nothing.
    """
    return None
