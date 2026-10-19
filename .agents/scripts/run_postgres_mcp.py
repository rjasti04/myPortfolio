#!/usr/bin/env python3
"""
.agents/scripts/run_postgres_mcp.py

Dynamic loader for the PostgreSQL Model Context Protocol (MCP) server.
Reads DATABASE_URL from .env at runtime, normalizes the connection scheme
for node-postgres (converting postgresql+asyncpg:// to postgresql://),
and launches @modelcontextprotocol/server-postgres via execvp.

Ensures Supabase/PostgreSQL credentials are never hardcoded into git-tracked files.
"""

from __future__ import annotations

import os
import re
import shutil
import sys
from pathlib import Path


def load_database_url(env_path: Path) -> str | None:
    if not env_path.exists():
        return os.environ.get("DATABASE_URL")

    # Read .env without external dotenv dependency
    try:
        content = env_path.read_text(encoding="utf-8")
        for line in content.splitlines():
            line_strip = line.strip()
            if not line_strip or line_strip.startswith("#"):
                continue
            if line_strip.startswith("DATABASE_URL="):
                val = line_strip.split("=", 1)[1].strip()
                # Strip matching surrounding quotes if present
                if (val.startswith('"') and val.endswith('"')) or (
                    val.startswith("'") and val.endswith("'")
                ):
                    val = val[1:-1]
                return val
    except Exception as e:
        sys.stderr.write(f"Error reading {env_path}: {e}\n")

    return os.environ.get("DATABASE_URL")


def normalize_db_url(url: str) -> str:
    # node-postgres expects postgresql:// or postgres://
    # SQLAlchemy asyncpg uses postgresql+asyncpg://
    if url.startswith("postgresql+asyncpg://"):
        return "postgresql://" + url[len("postgresql+asyncpg://") :]
    if url.startswith("postgres://"):
        return "postgresql://" + url[len("postgres://") :]
    return url


def main():
    root = Path(__file__).resolve().parent.parent.parent
    env_file = root / ".env"

    db_url = load_database_url(env_file)
    if not db_url:
        sys.stderr.write(
            "Error: DATABASE_URL not found in .env or environment.\n"
            "Please ensure .env contains a valid DATABASE_URL connecting to Supabase/PostgreSQL.\n"
        )
        sys.exit(1)

    normalized_url = normalize_db_url(db_url)

    npx_bin = shutil.which("npx")
    if not npx_bin:
        for fallback in (
            "/opt/homebrew/bin/npx",
            "/usr/local/bin/npx",
            "/usr/bin/npx",
        ):
            if Path(fallback).exists():
                npx_bin = fallback
                break

    if not npx_bin:
        sys.stderr.write("Error: 'npx' executable not found on PATH.\n")
        sys.exit(1)

    # Replace current process with npx @modelcontextprotocol/server-postgres
    args = [npx_bin, "-y", "@modelcontextprotocol/server-postgres", normalized_url]
    os.execv(npx_bin, args)


if __name__ == "__main__":
    main()
