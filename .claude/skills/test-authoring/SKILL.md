---
name: test-authoring
description: "Use when writing or changing tests: async pytest on SQLite, Node with jsdom, Vitest and Playwright in apps/, table-driven hook tests."
---

# Writing Tests in This Repository

The `testing` skill says which gates to run. This one says how to write the test.
`docs/TESTING.md` describes every suite; read its section for the one you are in.

## 1. What a Good Test Is Here

- **It fails without the change.** Run it against the old code, or break the new code on
  purpose, and see it fail for the reason you expect. A test nobody has seen fail proves
  nothing.
- **It names the defect it prevents**, in its name or a comment, so the failure is
  readable a year later.
- **It asserts behaviour**: a response, a row, the DOM, stored state. Not that a function
  was called, and not a private name.
- **It covers the refusal as well as the pass** wherever something may be refused: a
  guard, a limit, a permission, a validator.
- **Its expected value is worked out by hand**, not copied from the output.
- Never skip, delete or weaken a test to get green. If the test is wrong, say why in the
  commit.

## 2. Which Suite

| What changed | Where the test goes | Runner |
| :--- | :--- | :--- |
| An endpoint | `tests/backend/integration/` | pytest, `async_client` |
| Backend logic with no request | `tests/backend/unit/` | pytest |
| Quant's worker or API | `tests/backend/quant/` | pytest |
| A frontend module | `frontend/tests/` | Node test runner, jsdom |
| The build or its size budget | `scripts/tests/` | Node test runner |
| Quant's React code | `apps/quant/src/test/` | Vitest, Testing Library |
| A whole flow in Quant's browser app | `apps/quant/e2e/` | Playwright |
| Hunter's, Admin's or the shelf's React code | `apps/<app>/tests/unit/` | Vitest, Testing Library |
| What an app's build wrote: policy, metadata, files | `apps/<app>/tests/built/` | Vitest, after `build` |
| A whole flow in one of them | `apps/<app>/e2e/` | Playwright, after `build` |
| `shared/` | `shared/tests/` | Node test runner |
| A hook, a guard, a validator, Autopilot | `tests/tooling/` | pytest |

`npm test` globs one level (`frontend/tests/*.test.js`), so a test in a subfolder never
runs.

## 3. Backend (pytest)

```python
@pytest.mark.asyncio
async def test_the_anonymous_read_ignores_a_bad_token(async_client):
    """No auth dependency at all: even an invalid bearer is not looked at."""
    response = await async_client.get("/api/theme", headers={"Authorization": "Bearer not-a-token"})
    assert response.status_code == 200
```

- Mark every async test with `@pytest.mark.asyncio`: the mode is strict, and an unmarked
  one fails. An async fixture is a `@pytest_asyncio.fixture`.
- `tests/backend/conftest.py` sets the environment before the app is imported. Export
  nothing to run the suite, and import helpers from `tests/backend/helpers.py` or the
  `hunter_*helpers.py` beside it, never from `conftest`.
- The database is one in-memory SQLite that lives for the whole session. Rows from other
  tests are there: use your own user and unique values, assert on your rows and not on a
  table's count, and clean up a singleton table in a fixture.
- Every session shares one connection. Tasks that each open a session share a
  transaction, so test concurrency against PostgreSQL (`TEST_DATABASE_URL`), or not at all.
- Rate limits are off (`TESTING=true`), so a test of one switches it on itself.
- No network. Use `httpx.MockTransport` or a fake passed in, and inject the clock instead
  of sleeping.
- When the frontend calls the endpoint, add it to
  `tests/backend/integration/test_frontend_api_contract.py`.
- A test that needs a real browser takes the `browser` marker and `launch_or_skip`.

## 4. Frontend (Node and jsdom)

- Build the page with jsdom inside the test. Set the globals the module reads (`window`,
  `document`, and `matchMedia` when `js/config.js` is imported) **before** a dynamic
  `import()` of the module, and delete them in `after`.
- A module is loaded once per file. State left by one test is there in the next, so reset
  it, or give the case its own file.
- For anything that renders outside text, use a hostile string and assert on the parsed
  DOM (no element, no attribute), with the real copies in `frontend/vendor/`, as
  `frontend/tests/chat-render.test.js` does. A stubbed sanitiser tests the stub.

## 5. Quant's Frontend (Vitest and Playwright)

- Query by role or label, act with `userEvent`, and take data from
  `apps/quant/src/test/fixtures.ts`. `apps/quant/src/test/setup.ts` fills what jsdom lacks.
- A new page or dialog gets a case in `apps/quant/src/test/a11y.test.tsx`. A trading control
  gets one that shows a research-only superuser never sees it.
- Playwright runs against the production build, with every API call mocked by
  `page.route`. Build first, and assert that the console has no error and no request
  leaves the origin.
- Run Quant's tests on their own: beside another suite they time out.

### The Other Apps (`apps/hunter/`, `apps/admin/`, `apps/shelf/`)

- The first and third points above hold here too, with each app's own files. In Hunter and
  Admin `apps/<app>/tests/unit/page.tsx` renders a page and `apps/<app>/tests/stand-in.ts`
  has made-up API answers. In all three `apps/<app>/e2e/support.ts` refuses requests to other hosts. Import `test` from it: with no local API
  every page calls production.
- A module ported from `frontend/` brings its test with it, and the live one is the reference.
- A label, error sentence or API call that both sides hold is checked from the backend suite:
  the contract tests in `.claude/rules/apps-migration.md`.

## 6. Hooks, Guards and Validators (`tests/tooling/`)

- Run the real script as a subprocess, with the payload the tool sends, in a throwaway
  repository under `tmp_path`. Assert on the exit code and the text.
- Write a table: one `pytest.mark.parametrize` list of what must be refused and one of
  what must pass. A guard that refuses ordinary work gets switched off, so the second list
  matters as much.
- A validator check needs a failing case for each thing it rejects, built from a copy of
  the real files, and the real tree as the passing case.
- The secret scan skips `tests/`, `frontend/tests/` and `scripts/tests/`, so a fake
  credential goes there. Anywhere else, `apps/quant/` included, use a value that is plainly
  fake. Never split one to get past the scan: a real key split that way passes too.

## 7. Before Handing Over

- [ ] Each new test was seen to fail for the right reason.
- [ ] The file passes alone and with the whole suite. Order and leftover rows are the
      usual difference.
- [ ] `python3 scripts/check_docs.py --fix` after adding a file. `docs/TESTING.md` gives
      each suite's counts, and those for `tests/tooling/` are edited by hand.
