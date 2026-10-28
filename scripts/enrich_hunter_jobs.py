#!/usr/bin/env python3
"""Enrich Hunter LinkedIn jobs waiting in needs_input for a description.

Runs `enrichment.enrich_batch` for one application or for every active user:
one guarded guest-page GET per application, ever, with Hunter's own
User-Agent, within `HUNTER_ENRICH_PER_HOUR` (spec 2026-10-28, R16). A
throttled answer (999, 429, 403) ends the run. `--dry-run` lists what would
be tried and makes no request.
"""

from __future__ import annotations

import argparse
import asyncio
from pathlib import Path
import sys
from typing import Optional
from uuid import UUID

# Ensure repository root is on sys.path
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from dotenv import load_dotenv  # noqa: E402
from sqlalchemy import or_, select  # noqa: E402

# Ensure environment is loaded before server modules
load_dotenv()

from server.db.database import AsyncSessionLocal  # noqa: E402
from server.models.hunter import HunterApplication, HunterPosting  # noqa: E402
from server.models.user import User  # noqa: E402
from server.services.hunter import enrichment  # noqa: E402


async def run_enrichment(
    app_id: Optional[str] = None,
    limit: Optional[int] = None,
    delay: float = 1.0,
    dry_run: bool = False,
) -> int:
    """Enrich pending Hunter applications with missing titles and JDs."""
    async with AsyncSessionLocal() as db:
        if app_id:
            parsed_id = UUID(app_id)
            app = (
                await db.execute(select(HunterApplication).where(HunterApplication.id == parsed_id))
            ).scalar_one_or_none()
            if not app:
                print(f"Application {app_id} not found.")
                return 0
            user = (await db.execute(select(User).where(User.id == app.user_id))).scalar_one()
            users = [(user, parsed_id)]
        else:
            # Query active users
            user_rows = (await db.execute(select(User).where(User.is_active.is_(True)))).scalars().all()
            users = [(u, None) for u in user_rows]

        total_enriched = 0
        effective_limit = limit or 50

        for user, specific_app_id in users:
            print(f"\nProcessing user {user.email} (dry-run: {dry_run})...")
            if dry_run:
                query = (
                    select(HunterApplication.id)
                    .join(HunterPosting, HunterPosting.id == HunterApplication.posting_id)
                    .where(
                        HunterApplication.user_id == user.id,
                        HunterPosting.target == "linkedin",
                        HunterPosting.closed_at.is_(None),
                        or_(HunterApplication.enrich_attempts.is_(None), HunterApplication.enrich_attempts < 1),
                    )
                )
                query = query.where(
                    HunterApplication.id == specific_app_id
                    if specific_app_id
                    else HunterApplication.status == "needs_input"
                )
                pending = (await db.execute(query.limit(effective_limit))).scalars().all()
                print(f"Would try {len(pending)} application(s).")
                continue
            res = await enrichment.enrich_batch(
                db,
                user,
                app_id=specific_app_id,
                limit=effective_limit,
                delay=delay,
            )
            print(f"Result: {res['message']}")
            total_enriched += res["enriched"]
            if res["throttled"]:
                break

        return total_enriched


def main():
    parser = argparse.ArgumentParser(description="Enrich Hunter LinkedIn jobs once each, within the hourly budget.")
    parser.add_argument("--app-id", type=str, help="Specific Hunter application UUID to enrich.")
    parser.add_argument("--limit", type=int, default=None, help="Maximum number of applications to process.")
    parser.add_argument("--delay", type=float, default=1.0, help="Seconds to wait between requests (default: 1.0).")
    parser.add_argument("--dry-run", action="store_true", help="List what would be tried; no request, no write.")
    args = parser.parse_args()

    asyncio.run(
        run_enrichment(
            app_id=args.app_id,
            limit=args.limit,
            delay=args.delay,
            dry_run=args.dry_run,
        )
    )


if __name__ == "__main__":
    main()
