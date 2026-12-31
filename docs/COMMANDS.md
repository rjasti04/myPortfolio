# Local Development Commands Reference (`docs/COMMANDS.md`)

This guide collects all commands required to start local services, run the FastAPI backend, serve the frontend SPA, run database migrations, seed mock data with Faker, and execute quality gates.

---

## SSH to EC2 Instance
```bash
ssh -i ~/Downloads/rjt-ec2-key.pem ec2-user@54.235.220.179
```

## Kill Process on Port
```bash
lsof -ti :8000 | xargs kill -9
```

## ⚡ 1. Daily Development Quickstart

Run these in separate terminal tabs from the project root:

### Step 1: Start Local Supabase
```bash
# Start local Supabase containers (PostgreSQL, Studio, Auth, PostgREST)
supabase start

# Check status, local ports, and API keys
supabase status
```
> **Default Local Endpoints:**
> - Supabase Studio: [http://127.0.0.1:54323](http://127.0.0.1:54323)
> - Supabase API Gateway: [http://127.0.0.1:54321](http://127.0.0.1:54321)
> - Direct PostgreSQL DB: `postgresql://postgres:postgres@127.0.0.1:54322/postgres`
> - MCP server: `http://localhost:54321/mcp`

The local stack serves MCP itself, and that endpoint is what Antigravity's
committed `.agents/plugins/portfolio-agents/mcp_config.json` (`supabase-local`)
points at, so no launcher or credential is involved. A hosted Supabase project
belongs in the owner's user-level Antigravity configuration as
`https://mcp.supabase.com/mcp?project_ref=<ref>&read_only=true` and is never
committed: `scripts/check_agent_config.py` fails on any committed MCP server that
is not a loopback URL (see `docs/SECURITY.md`, "Agent guardrails").

---

### Step 2: Apply Database Migrations
Ensure the database schema matches current SQLAlchemy models:
```bash
cd server
PYTHONPATH=.. ../server/.venv/bin/alembic upgrade head
cd ..
```
Run by a coding agent, `alembic upgrade`, `downgrade` and `stamp` migrate
whichever database `DATABASE_URL` names, so Claude Code asks you to confirm each
one and Antigravity's guard refuses it; the offline `--sql` form needs neither.

---

### Step 3: Launch FastAPI Backend (Port 8000)
Runs Uvicorn with auto-reload, reading environment variables from `.env`:
```bash
server/.venv/bin/uvicorn server.main:app --reload --env-file .env --port 8000
```
> **Default API Endpoints:**
> - Swagger UI: [http://localhost:8000/docs](http://localhost:8000/docs)
> - OpenAPI JSON: [http://localhost:8000/openapi.json](http://localhost:8000/openapi.json)
> - Health Check: [http://localhost:8000/api/health](http://localhost:8000/api/health)

---

### Step 4: Launch Frontend Local Server (Port 8080)
Serves the `frontend/` directory with automatic resolution for extensionless routes (`/privacy`). The seven apps (`/arcade`, `/cron`, `/crypto`, `/diff`, `/json`, `/ucl`, `/worldcup`) are React pages served from `apps/shelf/dist/`, so build them first:
```bash
npm --prefix apps/shelf ci && npm --prefix apps/shelf run build
python scripts/serve.py 8080
```
> **Default Frontend URL:** [http://127.0.0.1:8080/](http://127.0.0.1:8080/)  
> *(Alternative: `python -m http.server 8080 --directory frontend`)*

---

### Step 5: Seed Mock Data (Faker Relational Seeder)
Populates all 8 relational tables (`users`, `user_sessions`, `user_activity_events`, `refresh_tokens`, `one_time_tokens`, `password_history`, `ai_conversations`, `audit_events`) in topological order.

**Method A: Standalone CLI Script**
```bash
# Quick seed: 5 users, 2 sessions each, 4 activity events each
PYTHONPATH=. server/.venv/bin/python scripts/seed_mock_data.py

# Custom batch: 15 users, 3 sessions each, 5 events each
PYTHONPATH=. server/.venv/bin/python scripts/seed_mock_data.py --users 15 --sessions 3 --events 5

# See all CLI options
PYTHONPATH=. server/.venv/bin/python scripts/seed_mock_data.py --help
```

**Method B: Trigger via FastAPI (while server is running)**
```bash
curl -X POST "http://localhost:8000/api/dev/seed" \
  -H "Content-Type: application/json" \
  -d '{
    "user_count": 10,
    "sessions_per_user": 2,
    "anonymous_sessions": 3,
    "events_per_session": 5,
    "conversations_per_user": 2,
    "default_password": "DevSeed123!"
  }'
```
*(All seeded users have default password `DevSeed123!` and can immediately sign in at `/auth/login`)*

---

## 🗄️ 2. Database & Migration Management

Commands must be run from inside the `server/` directory:

```bash
cd server

# Apply all pending migrations to database
PYTHONPATH=.. ../server/.venv/bin/alembic upgrade head

# Check current revision on database
PYTHONPATH=.. ../server/.venv/bin/alembic current

# Show migration history
PYTHONPATH=.. ../server/.venv/bin/alembic history

# Verify models and database schema are in sync (CI check)
PYTHONPATH=.. ../server/.venv/bin/alembic check

# Generate a new migration after modifying server/models/*.py
PYTHONPATH=.. ../server/.venv/bin/alembic revision --autogenerate -m "describe_changes"

# Rollback one migration revision
PYTHONPATH=.. ../server/.venv/bin/alembic downgrade -1

cd ..
```

If using Supabase CLI locally:
```bash
# Reset database and re-apply local migrations / seed.sql
supabase db reset

# Stop local Supabase containers when done
supabase stop
```

---

## 🧪 3. Testing & Code Quality Gates

Run the exact checks executed by CI (`.github/workflows/ci.yml`):

### Backend Lint & Tests
```bash
# 1. Backend Linting (Ruff)
server/.venv/bin/ruff check server tests scripts/seed_mock_data.py

# 2. Fast Parallel Backend Test Suite (All workers)
PYTHONPATH=. server/.venv/bin/pytest -n auto --dist worksteal tests/backend

# 3. Backend Tests with Coverage (Enforces >= 55% floor)
PYTHONPATH=. server/.venv/bin/pytest -n auto --dist worksteal --cov=server --cov-report=term-missing --cov-fail-under=55 tests/backend

# 4. Run a Single Test File
PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_seeder.py -vv
```

### Frontend Lint & Tests
```bash
# 1. Frontend Linters (ESLint + Stylelint)
npm run lint

# 2. Frontend Test Suite (Node test runner + jsdom)
npm test

# 3. Production Bundle Build (emits dist/)
npm run build
```

### Redesigned Apps Lint & Tests (`apps/shelf/`, ADR-041)
```bash
npm --prefix apps/shelf run typecheck && npm --prefix apps/shelf run lint
npm --prefix apps/shelf test              # Vitest: unit and carry-over tests
npm --prefix apps/shelf run build         # apps/shelf/dist/, each page written out as HTML
npm --prefix apps/shelf run test:dist     # the built pages: policy, metadata and files
npm --prefix apps/shelf run check:budget && npm --prefix apps/shelf run check:boundaries
npm --prefix apps/shelf run test:e2e      # Playwright, on the built pages
```

### Documentation & Security Invariants
```bash
# 1. Pinned CSP inline-script hashes
python3 scripts/check_csp_hashes.py

# 2. Document counts & token budgets
python3 scripts/check_docs.py --fix --show-tokens

# 3. Agent configuration invariants
python3 scripts/check_agent_config.py
```

---

## 🛠️ 4. Maintenance & Operations

### Clear 2FA / Emergency Account Unlock
Clears second factor and lockout counters for a locked-out account:
```bash
PYTHONPATH=. server/.venv/bin/python scripts/clear_2fa.py --email someone@example.com
```

### Update or Add Python Dependencies (ADR-021 Hash Locks)
Whenever editing `server/requirements.in` or `server/requirements-dev.in`:
```bash
# Recompile both locks with universal markers and sha256 hashes
server/.venv/bin/uv pip compile server/requirements.in --universal \
  --python-version 3.11 --generate-hashes -o server/requirements.txt

server/.venv/bin/uv pip compile server/requirements-dev.in --universal \
  --python-version 3.11 --generate-hashes -o server/requirements-dev.txt

# Verify dependency locks match
PYTHONPATH=. server/.venv/bin/pytest tests/backend/unit/test_dependency_locks.py
```

### Re-subset Self-Hosted Fonts
Run after adding a new Font Awesome icon used on the site:
```bash
server/.venv/bin/python scripts/vendor_fonts.py
```

### Standalone Operator SQL & Message-Broker Labs
The following files in `scripts/` are intentional manual operator and broker lab reference files (not part of automated CI):
- `scripts/sqls/activity.sql` — Ad-hoc SQL query for inspecting recent visitor session counts by IP (`psql "$DATABASE_URL" -f scripts/sqls/activity.sql`).
- `scripts/kafka-commands.md` & `scripts/kafka-poc.ipynb` — Local Kafka (KRaft) Docker CLI cheatsheet and interactive notebook lab.
- `scripts/rabbitmq-commands.md` & `scripts/rabbitmq-poc.ipynb` — Local RabbitMQ (AMQP + Management UI) Docker CLI cheatsheet and interactive notebook lab.

---

## 🌐 5. Default Ports & URLs Reference

| Service | Address / Port | Description |
| :--- | :--- | :--- |
| **Frontend SPA** | [http://127.0.0.1:8080](http://127.0.0.1:8080) | Local static server (`scripts/serve.py`) |
| **Redesigned apps (dev)** | [http://localhost:5177/cron.html](http://localhost:5177/cron.html) | Vite dev server (`npm --prefix apps/shelf run dev`); `run preview` serves the build on port 4177 |
| **FastAPI Backend** | [http://localhost:8000](http://localhost:8000) | Uvicorn development server |
| **API Swagger UI** | [http://localhost:8000/docs](http://localhost:8000/docs) | Interactive API exploration |
| **Supabase Studio** | [http://127.0.0.1:54323](http://127.0.0.1:54323) | Local Supabase web UI (tables, auth, SQL) |
| **Supabase API Gateway** | [http://127.0.0.1:54321](http://127.0.0.1:54321) | PostgREST & Auth local endpoint |
| **PostgreSQL Database** | `127.0.0.1:54322` | Direct local Postgres connection (`postgres/postgres`) |

---

## 🧩 6. Claude Code Plugin & Skill Management

### List Installed Plugins
```bash
claude plugin list
```

### Inspect Plugin Inventory & Projected Token Cost
Shows the plugin component inventory (skills, agents, hooks, MCP/LSP servers) and token estimates:
```bash
claude plugin details <plugin-name>

# Examples:
claude plugin details claude-code-setup
claude plugin details superpowers
```

### Inspect Plugin Skills on Disk
Plugins are cached under `~/.claude/plugins/cache/<marketplace>/<plugin-name>/<version>/skills/`. Omit the `@marketplace` suffix when locating by plugin directory name:
```bash
# List skills contributed by a plugin
ls ~/.claude/plugins/cache/*/<plugin-name>/*/skills/

# Example for claude-code-setup:
ls ~/.claude/plugins/cache/*/claude-code-setup/*/skills/

# Inspect a skill's instructions and prompt definition
cat ~/.claude/plugins/cache/*/<plugin-name>/*/skills/<skill-name>/SKILL.md
```

### Interactive Session Slash Commands
Inside an active `claude` session prompt:
- `/plugin` — Open the interactive plugin manager (enable, disable, or install plugins).
- `/skills` — List all loaded skills currently available to Claude.
- `/context` (or `/context all`) — Inspect session token usage and list loaded skills.

