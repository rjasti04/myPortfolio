#!/usr/bin/env python3
"""Standalone relational database seeder for local development & Supabase.

Populates all 8 relational tables (users, password_history, refresh_tokens,
one_time_tokens, ai_conversations, user_sessions, user_activity_events,
audit_events) maintaining full foreign key referential integrity.

Usage:
    PYTHONPATH=. python3 scripts/seed_mock_data.py --users 10 --sessions 3
"""

import argparse
import asyncio
import os
import sys
import time
from pathlib import Path

# Ensure repo root is on sys.path for direct execution
_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Seed local PostgreSQL/Supabase database with realistic Faker data."
    )
    parser.add_argument(
        "--users",
        type=int,
        default=5,
        help="Number of users to generate (default: 5)",
    )
    parser.add_argument(
        "--sessions",
        type=int,
        default=2,
        help="Authenticated sessions per user (default: 2)",
    )
    parser.add_argument(
        "--anon-sessions",
        type=int,
        default=2,
        help="Anonymous visitor sessions (default: 2)",
    )
    parser.add_argument(
        "--events",
        type=int,
        default=4,
        help="User activity events per session (default: 4)",
    )
    parser.add_argument(
        "--conversations",
        type=int,
        default=2,
        help="AI chat conversations per user (default: 2)",
    )
    parser.add_argument(
        "--password",
        type=str,
        default="DevSeed123!",
        help="Default plain password for generated users (default: DevSeed123!)",
    )
    return parser.parse_args()


async def main() -> None:
    # Guard: never run against production
    env = os.getenv("ENVIRONMENT", "").lower()
    app_env = os.getenv("APP_ENV", "").lower()
    if env == "production" or app_env == "production":
        print("ERROR: Seeding is strictly forbidden in production environments.", file=sys.stderr)
        sys.exit(1)

    args = parse_args()

    # Deferred imports after argument parsing and env loading
    from server.db.database import AsyncSessionLocal
    from server.services.seeder import SeederConfig, seed_entire_database

    config = SeederConfig(
        user_count=args.users,
        sessions_per_user=args.sessions,
        anonymous_sessions=args.anon_sessions,
        events_per_session=args.events,
        conversations_per_user=args.conversations,
        default_password=args.password,
    )

    print(f"[*] Starting database seeding for {config.user_count} users...")
    start_time = time.perf_counter()

    async with AsyncSessionLocal() as session:
        counts = await seed_entire_database(session=session, config=config)

    elapsed = round(time.perf_counter() - start_time, 2)
    print("\n[+] Database seeding completed successfully in", f"{elapsed}s:")
    print("--------------------------------------------------")
    for table, count in counts.items():
        print(f"  - {table:<22}: {count:>5} rows")
    print("--------------------------------------------------")
    print("[*] Ready in local Supabase / PostgreSQL.")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] in ("-h", "--help"):
        parse_args()
        sys.exit(0)
    asyncio.run(main())
