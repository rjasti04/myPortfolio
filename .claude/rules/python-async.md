---
trigger: glob
globs: "server/**, tests/backend/**"
description: "Structured concurrency, session lifecycle, cancellation safety and non-blocking I/O."
paths:
  - server/**
  - tests/backend/**
---

# Python Async Concurrency & Session Lifecycle Invariants

Rules for asynchronous backend code across FastAPI, SQLAlchemy, aiokafka, and Bedrock services.

## 1. Structured Concurrency & Task Management
- **Structured Task Lifecycles**: Use `asyncio.TaskGroup` (Python 3.11+) or `asyncio.gather(..., return_exceptions=True)`. Avoid untracked `asyncio.create_task()` background fire-and-forget tasks without storing a reference or handling cancellation.
- **Sleep & Timeouts**: Never call blocking `time.sleep()` in coroutines. Use `await asyncio.sleep()`. Enforce bounds on external network calls with `asyncio.timeout()` or `asyncio.wait_for()`.

## 2. Cancellation Safety (Strict)
- **Never Suppress `asyncio.CancelledError`**: In background worker loops (Kafka consumer, SSE tails, session flusher), catch `asyncio.CancelledError`, run any necessary cleanup, and re-raise it immediately:
  ```python
  except asyncio.CancelledError:
      logger.info("service_cancelled")
      raise
  ```
- **Shield Critical Finalizers**: If cleanup during cancellation requires async operations, protect it with `asyncio.shield()` or run in `finally:` with timeouts.

## 3. Database Session Lifecycle (`AsyncSessionLocal`)
- **No Concurrent Session Access**: SQLAlchemy's `AsyncSession` is NOT safe for concurrent operations. Never pass a single `AsyncSession` into `asyncio.gather()` across parallel coroutines.
- **Explicit Scoping**: In background tasks and workers, instantiate and close sessions explicitly per unit of work:
  ```python
  async with AsyncSessionLocal() as session:
      # perform transactional unit
  ```
- **FastAPI Endpoints**: Use FastAPI's dependency injection (`Depends(get_db)`) to bind session lifecycle to request lifetime.

## 4. Offloading Blocking Operations
- **CPU & Blocking I/O**: Do not execute synchronous file I/O, heavy cryptography, or synchronous blocking client SDK calls directly on the event loop. Offload with `await asyncio.to_thread(func, *args)`.
