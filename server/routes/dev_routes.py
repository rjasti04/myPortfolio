import os
import time
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from server.db.database import get_db
from server.services.seeder import SeederConfig, seed_entire_database

router = APIRouter(prefix="/dev", tags=["Development / Testing"])


def _check_dev_environment() -> None:
    """Enforces that development seeding cannot run in production or outside dev/testing."""
    env = os.getenv("ENVIRONMENT", "").lower()
    app_env = os.getenv("APP_ENV", "").lower()
    if env == "production" or app_env == "production":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Seeding is disabled in production environments.",
        )
    if os.getenv("TESTING", "").lower() != "true" and os.getenv("ALLOW_DEV_SEED", "").lower() != "true":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Seeding is disabled outside explicit dev/testing environments.",
        )


@router.post("/seed", status_code=status.HTTP_200_OK)
async def seed_database_endpoint(
    config: SeederConfig = SeederConfig(),
    db: AsyncSession = Depends(get_db),
):
    """Seed all 8 relational tables with mock data using Faker.

    Strictly disabled when ENVIRONMENT=production or APP_ENV=production.
    """
    _check_dev_environment()
    start_time = time.perf_counter()

    try:
        counts = await seed_entire_database(session=db, config=config)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Database seeding failed: {exc}",
        ) from exc

    duration_ms = round((time.perf_counter() - start_time) * 1000, 2)
    return {
        "status": "success",
        "counts": counts,
        "duration_ms": duration_ms,
    }
