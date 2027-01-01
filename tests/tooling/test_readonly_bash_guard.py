"""A read-only subagent stays read-only through Bash.

The read-only agents in .claude/agents/ remove Write, Edit and NotebookEdit from
themselves and keep Bash, which can `sed -i`, redirect and `git commit`. In
acceptEdits, auto or bypassPermissions mode the subagent inherits the main
session's mode, so nothing else held them to the promise. readonly-bash.py does,
for any agent whose `disallowedTools` removes both Write and Edit, and it is
inert for everyone else.

The refused cases cover every row of the policy's refused column. The allowed
ones are what a reviewer or the verifier really runs: a guard that blocks
`npm test` gets switched off, which is the same as not having one.
"""

from __future__ import annotations

import importlib.util
import io
import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
GUARD = ROOT / ".claude/hooks/readonly-bash.py"
AGENT = "security-reviewer"


def run(command: str, agent: str | None = AGENT, root: Path = ROOT,
        cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    payload: dict = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": str(cwd or root)}
    if agent is not None:
        payload["agent_type"] = agent
    return subprocess.run(
        [sys.executable, str(GUARD)], input=json.dumps(payload), cwd=root,
        capture_output=True, text=True,
        env={"PATH": "/usr/bin:/bin:/usr/local/bin", "HOME": "/home/x", "CLAUDE_PROJECT_DIR": str(root)},
    )


def load_guard():
    spec = importlib.util.spec_from_file_location("readonly_bash", GUARD)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


REFUSED = [
    ("sed -i", "sed -i 's/a/b/' docs/API.md"),
    ("sed -n -i cluster", "sed -ni 's/a/b/p' docs/API.md"),
    ("sed w command", "sed -n 's/a/b/w out.txt' docs/API.md"),
    ("redirect into the repo", "echo x > notes.md"),
    ("append into the repo", "printf x >> docs/API.md"),
    ("heredoc into the repo", "cat > notes.md <<'EOF'\nx\nEOF"),
    ("absolute path inside the repo", f"echo x > {ROOT}/notes.md"),
    ("relative redirect after cd", "cd /tmp && echo x > notes.md"),
    ("tee", "echo x | tee notes.md"),
    ("cp", "cp /tmp/a docs/API.md"),
    ("mv", "mv docs/API.md /tmp/"),
    ("rm", "rm notes.md"),
    ("touch", "touch notes.md"),
    ("mkdir", "mkdir scratch"),
    ("curl -o", "curl -o x.js https://example.com/x.js"),
    ("git commit", "git commit -am wip"),
    ("git add", "git add ."),
    ("git checkout", "git checkout -- ."),
    ("git stash", "git stash"),
    ("git push", "git push"),
    ("git branch create", "git branch feature"),
    ("git -c", "git -c core.pager=cat log"),
    ("git diff --output", "git diff --output=x.patch"),
    ("check_docs --fix", "python3 scripts/check_docs.py --fix"),
    ("generate_resume without --check", "python3 scripts/generate_resume.py"),
    ("npm run format", "npm run format"),
    ("npm install", "npm install left-pad"),
    ("npx", "npx prettier --write ."),
    # Extra arguments reach the tool behind the script.
    ("npm lint --fix", "npm run lint -- --fix"),
    ("npm lint:css --fix", "npm run lint:css -- --fix"),
    ("npm format:check --write", "npm run format:check -- --write ."),
    ("npm check:docs --fix", "npm run check:docs -- --fix"),
    ("npm audit script fix", "npm run audit fix"),
    ("npm test report file", "npm test -- --test-reporter-destination=x.txt"),
    ("npm test preload", "npm test -- --import=./x.mjs"),
    ("npm script shell", "npm run lint --script-shell=./x.sh"),
    # Quant (2026-11-12-agent-config-modernization R31).
    ("quant install", "npm --prefix apps/quant install"),
    ("quant ci", "npm --prefix apps/quant ci"),
    ("quant dev server", "npm --prefix apps/quant run dev"),
    ("quant preview server", "npm --prefix apps/quant run preview"),
    ("quant watcher", "npm --prefix apps/quant run test:watch"),
    ("quant unknown script", "npm --prefix apps/quant run format"),
    ("quant lint --fix", "npm --prefix apps/quant run lint -- --fix"),
    ("quant build elsewhere", "npm --prefix apps/quant run build -- --outDir src"),
    ("quant snapshot update", "npm --prefix apps/quant test -- -u"),
    ("quant snapshot update, long", "npm --prefix apps/quant test -- --update"),
    ("quant report file", "npm --prefix apps/quant test -- --reporter=json --outputFile=src/x.json"),
    ("quant coverage", "npm --prefix apps/quant test -- --coverage"),
    ("quant reporter from a path", "npm --prefix apps/quant test -- --reporter ./x.js"),
    ("quant config from a path", "npm --prefix apps/quant test -- --config /tmp/x.ts"),
    ("quant e2e snapshot update", "npm --prefix apps/quant run test:e2e -- --update-snapshots"),
    # Admin (2026-12-29-admin-instrument).
    ("admin install", "npm --prefix apps/admin install"),
    ("admin ci", "npm --prefix apps/admin ci"),
    ("admin dev server", "npm --prefix apps/admin run dev"),
    ("admin preview server", "npm --prefix apps/admin run preview"),
    ("admin watcher", "npm --prefix apps/admin run test:watch"),
    ("admin unknown script", "npm --prefix apps/admin run format"),
    ("admin lint --fix", "npm --prefix apps/admin run lint -- --fix"),
    ("admin build elsewhere", "npm --prefix apps/admin run build -- --outDir src"),
    ("admin snapshot update", "npm --prefix apps/admin test -- -u"),
    ("admin built tests, snapshot update", "npm --prefix apps/admin run test:dist -- -u"),
    ("admin e2e snapshot update", "npm --prefix apps/admin run test:e2e -- --update-snapshots"),
    ("admin e2e output directory", "npm --prefix apps/admin run test:e2e -- --output src"),
    ("admin screenshots with an argument", "npm --prefix apps/admin run test:visual -- theme"),
    ("npm test in admin", "cd apps/admin && npm test"),
    ("admin ci after --", "npm --prefix apps/admin -- ci"),
    ("two apps at once", "npm --prefix apps/quant --prefix apps/admin test"),
    ("a script only admin has, in quant", "npm --prefix apps/quant run test:visual"),
    ("a script only admin has, at the root", "npm run test:visual"),
    ("an app the guard does not know", "npm --prefix apps/elsewhere test"),
    ("a path out of admin", "npm --prefix apps/admin/../../../tmp test"),
    # It names the program Playwright starts.
    ("a browser from /tmp", "CHROMIUM_PATH=/tmp/chromium npm --prefix apps/admin run test:e2e"),
    ("a browser beside the installed one", "CHROMIUM_PATH=/opt/pw-browsers/chromium/../x npm --prefix apps/admin run test:e2e"),
    ("a browser from a variable", "CHROMIUM_PATH=$X npm --prefix apps/admin run test:e2e"),
    ("a browser from /tmp, on its own", "CHROMIUM_PATH=/tmp/chromium; npm --prefix apps/admin run test:e2e"),
    ("a browser from a loop", "for CHROMIUM_PATH in /tmp/x; do npm --prefix apps/admin run test:e2e; done"),
    ("a browser that is read", "read CHROMIUM_PATH < /dev/null; npm --prefix apps/admin run test:e2e"),
    ("an exported browser from /tmp", "export CHROMIUM_PATH=/tmp/chromium; npm --prefix apps/admin run test:visual"),
    # The redesigned apps (ADR-041).
    ("shelf install", "npm --prefix apps/shelf install"),
    ("shelf dev server", "npm --prefix apps/shelf run dev"),
    ("shelf preview server", "npm --prefix apps/shelf run preview"),
    ("a script only admin has, in shelf", "npm --prefix apps/shelf run test:visual"),
    ("shelf built tests, snapshot update", "npm --prefix apps/shelf run test:dist -- -u"),
    ("hunter install", "npm --prefix apps/hunter install"),
    ("hunter dev server", "npm --prefix apps/hunter run dev"),
    ("hunter watcher", "npm --prefix apps/hunter run test:watch"),
    ("a script only admin and portfolio have, in hunter", "npm --prefix apps/hunter run test:visual"),
    ("hunter snapshot update", "npm --prefix apps/hunter test -- -u"),
    ("hunter lint --fix", "npm --prefix apps/hunter run lint -- --fix"),
    ("hunter e2e snapshot update", "npm --prefix apps/hunter run test:e2e -- --update-snapshots"),
    ("portfolio ci", "npm --prefix apps/portfolio ci"),
    ("portfolio preview server", "npm --prefix apps/portfolio run preview"),
    ("portfolio built tests, snapshot update", "npm --prefix apps/portfolio run test:dist -- -u"),
    ("portfolio screenshots with an argument", "npm --prefix apps/portfolio run test:visual -- theme"),
    ("an app that does not exist", "npm --prefix apps/other test"),
    ("another prefix", "npm --prefix extension run lint"),
    ("an absolute prefix", "npm --prefix /tmp/elsewhere test"),
    ("a prefix after the script", "npm run lint --prefix /tmp/elsewhere"),
    ("a second prefix", "npm --prefix apps/quant --prefix /tmp/elsewhere test"),
    ("a short prefix", "npm -C /tmp/elsewhere test"),
    ("an abbreviated prefix", "npm run lint --pref=/tmp/elsewhere"),
    ("a worker-grants script", "python3 scripts/check_quant_worker_grants.py"),
    ("quant's own eslint --fix", "apps/quant/node_modules/.bin/eslint --fix apps/quant/src"),
    # npm reads every word after `--` as one more word, its command included.
    ("npm install after --", "npm -- install left-pad"),
    ("npm run format after --", "npm -- run format"),
    ("npm run, then the script after --", "npm run -- format"),
    ("npm audit, then fix after --", "npm audit -- fix"),
    ("quant ci after --", "npm --prefix apps/quant -- ci"),
    ("npm version, then install", "npm -v -- install x"),
    ("an option that swallows the command", "npm --depth ls run format"),
    ("npm help in a browser", "npm help npm --viewer=browser --browser=x"),
    ("a reader with another shell", "npm ls --script-shell=x"),
    ("a quant report page", "npm --prefix apps/quant test -- --reporter=html"),
    ("a quant e2e report page", "npm --prefix apps/quant run test:e2e -- --reporter html"),
    # A tool that runs code runs the repository's. /tmp is where an agent can write.
    ("node test from /tmp", "node --test /tmp/x.test.js"),
    ("node test from /tmp, relative", "node --test ../../../tmp/x.test.js"),
    ("node test through npm from /tmp", "npm test -- /tmp/x.test.js"),
    ("node test of a script", "node --test scripts/optimize.mjs"),
    ("node test reporter from /tmp", "node --test --test-reporter=/tmp/r.mjs"),
    ("node test reporter by name", "npm test -- --test-reporter evil-reporter"),
    ("node env file", "node --test --env-file=x frontend/tests/a.test.js"),
    ("node snapshots", "node --test --test-update-snapshots"),
    ("node profile", "node --cpu-prof --test"),
    ("node import in a brace list", "npm test -- {--import,./x.mjs}"),
    ("pytest from /tmp", "pytest /tmp/test_x.py"),
    ("pytest config from /tmp", "pytest -c /tmp/pytest.ini"),
    ("pytest config from /tmp, attached", "pytest -c/tmp/pytest.ini"),
    ("pytest rootdir in /tmp", "pytest --rootdir=/tmp"),
    ("pytest arguments from /tmp", "pytest @/tmp/args.txt"),
    ("pytest log file", "pytest --log-file=AGENTS.md"),
    ("pytest log file, as an ini option", "pytest -o log_file=AGENTS.md"),
    ("pytest on a variable", "for f in /tmp/a.py; do pytest \"$f\"; done"),
    ("alembic config from /tmp", "alembic -c /tmp/alembic.ini current"),
    ("npm test in quant", "cd apps/quant && npm test -- -u"),
    ("npm test in /tmp", "cd /tmp && npm test"),
    ("npm test after a cd back in a subshell", f"cd /tmp; (cd {ROOT}); npm test"),
    ("npm test after an unknown cd", "cd \"$X\" && npm test"),
    ("npm test after a bare cd", "cd && npm test"),
    ("pytest in /tmp", "command cd /tmp && pytest x.py"),
    ("a script of the same name in /tmp", "cd /tmp && python3 scripts/check_docs.py"),
    ("env -C", "env -C /tmp npm test"),
    ("env --chdir", "env --chdir=/tmp npm test"),
    ("find -exec node test in /tmp", "find /tmp -name x.test.js -exec node --test {} +"),
    ("xargs node test", "echo /tmp/x.test.js | xargs node --test"),
    ("xargs check_docs --fix", "echo --fix | xargs env python3 scripts/check_docs.py"),
    # A variable in front of a command, or exported, can load code or configuration.
    ("NODE_OPTIONS", "NODE_OPTIONS=--require=/tmp/x.js npm test"),
    ("npm_config_*", "npm_config_script_shell=/tmp/x npm run lint"),
    ("NODE_OPTIONS through env", "env NODE_OPTIONS=--require=/tmp/x.js npm test"),
    ("NODE_OPTIONS exported", "export NODE_OPTIONS=--require=/tmp/x.js; npm test"),
    ("NODE_OPTIONS exported by name", "NODE_OPTIONS=--require=/tmp/x.js; export NODE_OPTIONS; npm test"),
    ("every variable exported", "set -a; NODE_OPTIONS=--require=/tmp/x.js; npm test"),
    ("HOME", "HOME=/tmp npm test"),
    ("HOME, already exported", "HOME=/tmp; npm test"),
    ("HOME in a loop", "for HOME in /tmp; do npm test; done"),
    ("PWD", "PWD=/tmp; cd \"$PWD\" && npm test"),
    ("PATH in /tmp", "PATH=/tmp/bin:$PATH npm test"),
    ("HOME read", "read -r HOME < /tmp/x; npm test"),
    ("HOME printed", "printf -v HOME /tmp; npm test"),
    ("PYTHONPATH in /tmp", "PYTHONPATH=.:/tmp pytest"),
    ("PYTEST_ADDOPTS", "PYTEST_ADDOPTS='-p x' pytest"),
    ("RIPGREP_CONFIG_PATH", "RIPGREP_CONFIG_PATH=/tmp/rc rg x"),
    # A long option may be cut short, and some options run a program.
    ("sed --in-pl", "sed --in-pl s/a/b/ AGENTS.md"),
    ("sed --expr", "sed --expr='w AGENTS.md' docs/API.md"),
    ("sed s||| with w", "sed -n 's|a|b|w AGENTS.md' docs/API.md"),
    ("sort --outp", "sort --outp=AGENTS.md docs/API.md"),
    ("sort --compress-program", "sort --compress-program=/tmp/x docs/API.md"),
    ("git diff --outp", "git diff --outp=x"),
    ("check_docs --fi", "python3 scripts/check_docs.py --fi"),
    ("rg --hostname-bin", "rg --hostname-bin=/tmp/x foo"),
    ("tree -ao", "tree -ao notes.md"),
    ("json.tool's second operand", "python3 -m json.tool package.json AGENTS.md"),
    ("awk @include", "awk '@include \"/tmp/x.awk\"'"),
    ("awk -o", "awk -oAGENTS.md '{print}' docs/API.md"),
    ("awk -o after -e", "awk -e '{print}' -oAGENTS.md docs/API.md"),
    ("awk -e attached", "awk -e'BEGIN{system(\"date\")}'"),
    ("awk printing a brace into a file", "awk '{print \"}\" > \"AGENTS.md\"}' docs/API.md"),
    ("ruff --fix", "ruff check --fix server"),
    ("ruff format", "ruff format server"),
    ("python3 -c", "python3 -c \"print(1)\""),
    ("python3 -", "python3 - < /tmp/x.py"),
    ("python3 fed a heredoc", "python3 <<'EOF'\nprint(1)\nEOF"),
    ("another python script", "python3 scripts/optimize_images.py"),
    ("node -e", "node -e \"1\""),
    ("bash -c", "bash -c 'ls'"),
    ("eval", "eval ls"),
    ("source", "source .claude/hooks/session-start.sh"),
    ("command substitution", "echo $(git rev-parse HEAD)"),
    ("backticks", "echo `date`"),
    ("process substitution", "diff <(git show HEAD:README.md) README.md"),
    ("find -delete", "find . -name x -delete"),
    ("find -exec a writer", "find . -name x -exec rm {} +"),
    ("xargs a writer", "git ls-files | xargs rm"),
    ("a write on a second line", "git status\nsed -i 's/a/b/' docs/API.md"),
    ("pytest --basetemp", "pytest --basetemp=server"),
    ("pytest html report", "pytest --cov=server --cov-report=html"),
    ("alembic revision", "cd server && alembic revision -m x"),
    # They migrate whatever database the repo-root .env names (20260928-CS1).
    ("alembic upgrade", "cd server && PYTHONPATH=.. alembic upgrade head"),
    ("alembic downgrade", "cd server && PYTHONPATH=.. alembic downgrade -1"),
    # A local tool is judged as the tool it names, so its writing modes still go.
    ("venv python -c", "server/.venv/bin/python -c 'print(1)'"),
    ("venv ruff --fix", "server/.venv/bin/ruff check --fix server"),
    ("sort -o", "sort -o notes.md docs/API.md"),
    ("uniq's second operand", "uniq docs/API.md notes.md"),
    ("awk printing into a file", "awk '{print > \"x\"}' docs/API.md"),
    ("awk running a command", "awk 'BEGIN { system(\"date\") }'"),
    ("a repo file run directly", "./scripts/check_docs.py"),
    ("unbalanced quoting", "grep 'x docs/API.md"),
    # claude: only a mod's two gates, with one operand and no flags.
    ("claude -p", "claude -p 'edit the files'"),
    ("claude plugin install", "claude plugin install x@y"),
    ("claude plugin validate with a flag", "claude plugin validate --fix ./mod"),
    ("claude plugin test with two operands", "claude plugin test ./mod ./other"),
    ("bare claude", "claude"),
    ("claude -v", "claude -v"),
    # The second security review of phase 4. A redirect goes to /dev/null or /tmp, and
    # its target is written out.
    ("a redirect through $PWD", "echo x > /${PWD}/docs/API.md"),
    ("a redirect through a glob", "echo x > /tmp/*"),
    ("a redirect to a variable", "echo x > \"$f\""),
    ("a redirect to npm's configuration", "echo x > /root/.npmrc"),
    ("a redirect home", "echo x >> ~/.bashrc"),
    ("a redirect onto a program", "echo x > /usr/local/bin/git"),
    ("a redirect out of /tmp", "echo x > /tmp/../etc/profile"),
    ("&> into the repo", "ls &> docs/API.md"),
    (">| into the repo", "ls >| docs/API.md"),
    (">& into the repo", "ls >& docs/API.md"),
    ("exec with a redirect", "exec 3> docs/API.md"),
    # Words that arrive on standard input cannot be read.
    ("xargs git", "printf '%s\\n' commit -am x | xargs git"),
    ("xargs sed", "printf '%s\\n' -i s/a/b/ docs/API.md | xargs sed"),
    ("xargs sort", "echo -o docs/API.md | xargs sort docs/API.md"),
    ("xargs env", "echo rm docs/API.md | xargs env"),
    ("xargs time", "echo rm docs/API.md | xargs time"),
    ("xargs xargs", "echo git commit | xargs xargs git"),
    # What the shell expands after the check could be an option, a script or a file.
    ("an option in a variable", "X=-i; sed $X s/a/b/ docs/API.md"),
    ("an option from a loop", "for o in -n -i; do sed $o s/a/b/ docs/API.md; done"),
    ("an option set later in the loop", "y=a; for i in 1 2; do sed $y s/a/b/ docs/API.md; y=-i; done"),
    ("an option two steps away", "y=a; x=b; while :; do sed $y s/a/b/ docs/API.md; y=$x; x=-i; done"),
    ("an option from read", "x=a; read -r x <<< -i; sed $x s/a/b/ docs/API.md"),
    ("an option from read -a", "x=a; read -ax <<< -i; sed $x s/a/b/ docs/API.md"),
    ("an option from printf", "x=a; printf -vx %s -i; sed $x s/a/b/ docs/API.md"),
    ("an option from a default", "x=a; unset x; sed ${x:=-i} s/a/b/ docs/API.md"),
    ("an option in the arguments", "set -- a -i s/a/b/; sed \"x$@\" docs/API.md"),
    ("an option in a brace list", "sed {-i,s/a/b/} docs/API.md"),
    ("an option beside a quoted variable", "sed {-i,\"${x}\"} s/a/b/ docs/API.md"),
    ("half an option in a brace list", "git diff --out{put,x}=docs/API.md"),
    ("an option spelled in hex", "sed $'\\x{2d}i' s/a/b/ docs/API.md"),
    ("a git command in a variable", "x=commit; git $x -am x"),
    ("a tool in a variable", "x=rm; $x docs/API.md"),
    ("a sed script in a variable", "sed \"$x\" docs/API.md"),
    ("part of a sed script in a variable", "sed \"s/a/$x/\" docs/API.md"),
    ("an awk program in a variable", "awk \"$x\" docs/API.md"),
    ("a second file from a list", "uniq docs/{API,SECURITY}.md"),
    ("a second file from a glob", "uniq docs/A*.md"),
    ("a second file from a variable", "f='a b'; python3 -m json.tool $f"),
    # sed's `w` and `e`, wherever they stand.
    ("sed w after an address and a space", "sed -n '/x/ w notes.md' docs/API.md"),
    ("sed w after a flagged address", "sed -n '/x/Iw notes.md' docs/API.md"),
    ("sed w after \\%…%", "sed -n '\\%x%w notes.md' docs/API.md"),
    ("sed w after a range", "sed -n '1,/x/!w notes.md' docs/API.md"),
    ("sed w after a delimiter in brackets", "sed 's/[/]/x/w notes.md' docs/API.md"),
    ("sed w after a label", "sed ':a;w notes.md' docs/API.md"),
    ("sed w in a second script", "sed -e 'a\\' -e 'x' -e 'w notes.md' docs/API.md"),
    ("sed e after an address", "sed '/x/ e' docs/API.md"),
    ("sed s///e", "sed 's/x/date/ge' docs/API.md"),
    # awk prints into a file or a pipe over several lines too.
    ("awk print over two lines", "awk '{print \"a\",\n\"b\" > \"notes.md\"}' docs/API.md"),
    ("awk print over a choice", "awk '{print $1 ?\n\"a\" :\n\"b\" > \"notes.md\"}' docs/API.md"),
    ("awk print behind brackets", "awk '{printf(\"%s\", $1) > \"notes.md\"}' docs/API.md"),
    ("awk print between divisions", "awk '{x = 4 / 2; print > \"notes.md\"; y = 1 / 2}' docs/API.md"),
    ("awk print between quotes in patterns", "awk '/\"/ {print > \"notes.md\"} /\"/' docs/API.md"),
    ("awk print after a comment", "awk '# don\"t\n{print > \"notes.md\"}' docs/API.md"),
    ("awk piping", "awk '{print | \"sh\"}' docs/API.md"),
    # git runs programs its repository's configuration names.
    ("git in another repository", "git -C /tmp/evil status"),
    ("git in another repository, second", "git -C docs -C /tmp/evil status"),
    ("git after a cd", "cd /tmp/evil && git status"),
    ("git after a cd in a subshell", "(cd /tmp/evil && git status)"),
    ("git after a cd later in the loop", "for i in 1 2; do git status; cd /tmp/evil; done"),
    ("git with another git directory", "git --git-dir=/tmp/evil log"),
    ("git in a function", "ls() { git status; }; cd /tmp/evil; ls"),
    ("git through CDPATH", "CDPATH=/tmp; cd docs && git status"),
    # Code from elsewhere.
    ("find -execdir", "find apps/quant/package.json -execdir npm run build \\;"),
    ("find -okdir", "find apps/quant/package.json -okdir npm test \\;"),
    ("NODE_OPTIONS on its own", "NODE_OPTIONS=--require=/tmp/x.js; npm test"),
    ("arguments made variables", "set -k; git status GIT_DIR=/tmp/evil"),
    ("npm_config_* on its own", "npm_config_script_shell=/tmp/x; npm test"),
    ("another program as a scanner", "GITLEAKS_BIN=/usr/bin/sort pytest tests/tooling/test_secret_scan_config.py"),
    ("ruff told to fix by its configuration", "ruff check --config 'fix = true' server"),
    ("git tag cut short", "git tag --del v1"),
    # Bash evaluates some words a second time.
    ("a substitution spelled in hex", "x=$'a[\\x24(date)]'; [[ x -eq 0 ]]"),
    ("a substitution spelled in two quotes", "x='a[$''(date)]'; [[ x -eq 0 ]]"),
    ("a value expanded as a prompt", "read -r x < /tmp/x; echo \"${x@P}\""),
    ("the clock", "date -us 2020-01-01"),
    ("the clock through xargs", "cat /tmp/x | xargs date"),
    # The lexer (test_bash_lexer.py) shows a write that comments used to hide.
    ("a write between two apostrophes", "# it's\nsed -i s/a/b/ docs/API.md\n# it's"),
    ("a write after a here-string", "cat <<< x\nsed -i s/a/b/ docs/API.md"),
]

VERIFIER_GATES = [
    "ruff check server tests",
    "PYTHONPATH=. pytest -q --cov=server --cov-report=term-missing --cov-fail-under=55",
    "npm run lint",
    "npm test",
    "python3 scripts/check_csp_hashes.py",
    "python3 scripts/check_docs.py --show-tokens",
]

ALLOWED = [
    ("documented sed recipe", "sed -n '284,298p' docs/JAVASCRIPT.md"),
    ("documented grep recipe", "grep -n '#region' frontend/styles.css"),
    ("security-audit route search", "grep -rn --exclude-dir=.venv 'add_api_route' server/routes"),
    ("stderr to /dev/null", "grep -q x docs/API.md 2>/dev/null"),
    ("pipeline", "git ls-files | grep '\\.py$' | wc -l"),
    ("git status", "git status --short"),
    ("git diff", "git diff --stat HEAD~1"),
    ("git log", "git --no-pager log --oneline -5"),
    ("git show", "git show HEAD --stat"),
    ("git -C", "git -C server diff"),
    ("git branch --show-current", "git branch --show-current"),
    ("git stash list", "git stash list"),
    ("git show into /tmp", "git show HEAD:README.md > /tmp/readme.md"),
    ("multi-line reads", "git status --short\ngit diff --stat"),
    ("for loop", "for f in docs/*.md; do wc -l \"$f\"; done"),
    ("find -exec a reader", "find frontend -name '*.js' -exec grep -l fetch {} +"),
    ("xargs a reader", "git ls-files docs | xargs wc -l"),
    ("jq with a comparison", "jq '.hooks | length > 1' .claude/settings.json"),
    ("awk with a comparison", "awk '$1 > 5 {print $1}' docs/API.md"),
    ("npm test to a scratch log", "npm test > /tmp/npm-test.log 2>&1"),
    ("alembic check", "cd server && PYTHONPATH=.. alembic check"),
    ("alembic upgrade --sql", "cd server && PYTHONPATH=.. alembic upgrade head --sql"),
    # AGENTS.md §6's fallbacks when a tool is not on PATH (20260928-CS6).
    ("venv pytest", "PYTHONPATH=. server/.venv/bin/pytest -q"),
    ("venv ruff", "server/.venv/bin/ruff check server tests"),
    ("home-dir pytest", "~/.local/bin/pytest -q"),
    ("targeted node test", "node --test frontend/tests/activity-charts.test.js"),
    ("command -v", "command -v jq"),
    ("resume check", "npm run check:resume"),
    ("one node test through npm", "npm test -- --test-name-pattern=chat"),
    ("quiet npm script", "npm run lint --silent"),
    ("npm version", "npm --version"),
    ("ui standards", "python3 scripts/check_ui_standards.py"),
    # Quant (2026-11-12-agent-config-modernization R31).
    ("quant typecheck", "npm --prefix apps/quant run typecheck"),
    ("quant lint", "npm --prefix apps/quant run lint"),
    ("quant test", "npm --prefix apps/quant test"),
    ("quant test, spelled out", "npm --prefix=apps/quant run test"),
    ("quant test to a scratch log", "npm --prefix apps/quant test > /tmp/quant.log 2>&1"),
    ("one quant test", "npm --prefix apps/quant test -- src/test/risk.test.tsx -t 'saves a limit' --reporter=dot"),
    ("quant build", "npm --prefix apps/quant run build"),
    ("quant budget", "npm --prefix ./apps/quant run check:budget"),
    ("quant boundaries", "npm --prefix apps/quant/ run check:boundaries"),
    ("quant e2e", "npm --prefix apps/quant run test:e2e -- --trace off --project chromium"),
    ("quant packages", "npm --prefix apps/quant ls typescript"),
    # Admin (2026-12-29-admin-instrument).
    ("admin typecheck", "npm --prefix apps/admin run typecheck"),
    ("admin lint", "npm --prefix apps/admin run lint"),
    ("admin test", "npm --prefix apps/admin test"),
    ("one admin test", "npm --prefix apps/admin test -- tests/unit/users.test.tsx -t Users --reporter=dot"),
    ("admin build", "npm --prefix apps/admin run build"),
    ("admin built tests", "npm --prefix apps/admin run test:dist"),
    ("admin budget", "npm --prefix=apps/admin run check:budget"),
    ("admin boundaries", "npm --prefix ./apps/admin/ run check:boundaries"),
    ("admin e2e", "CHROMIUM_PATH=/opt/pw-browsers/chromium npm --prefix apps/admin run test:e2e -- --trace off"),
    ("admin screenshots", "CHROMIUM_PATH=/opt/pw-browsers/chromium npm --prefix apps/admin run test:visual"),
    ("shelf typecheck", "npm --prefix apps/shelf run typecheck"),
    ("one shelf test", "npm --prefix apps/shelf test -- tests/unit/pages/cron.test.tsx"),
    ("shelf built tests", "npm --prefix apps/shelf run test:dist"),
    ("shelf e2e", "CHROMIUM_PATH=/opt/pw-browsers/chromium npm --prefix apps/shelf run test:e2e -- --trace off"),
    ("hunter typecheck", "npm --prefix apps/hunter run typecheck"),
    ("hunter lint", "npm --prefix apps/hunter run lint"),
    ("one hunter test", "npm --prefix apps/hunter test -- tests/unit/page.tsx --reporter=dot"),
    ("hunter build", "npm --prefix apps/hunter run build"),
    ("hunter built tests", "npm --prefix apps/hunter run test:dist"),
    ("hunter boundaries", "npm --prefix apps/hunter run check:boundaries"),
    ("hunter e2e", "CHROMIUM_PATH=/opt/pw-browsers/chromium npm --prefix apps/hunter run test:e2e -- --trace off"),
    ("portfolio test", "npm --prefix apps/portfolio test"),
    ("portfolio build", "npm --prefix apps/portfolio run build"),
    ("portfolio budget", "npm --prefix apps/portfolio run check:budget"),
    ("portfolio comparison", "CHROMIUM_PATH=/opt/pw-browsers/chromium npm --prefix apps/portfolio run test:visual"),
    # The rule that a tool runs the repository's own code leaves these alone.
    ("npm test from an explicit root", f"cd {ROOT} && npm test"),
    ("npm test from the project directory", "cd \"$CLAUDE_PROJECT_DIR\" && npm test"),
    ("npm test with a time limit", "timeout 600 npm test"),
    ("npm packages", "npm ls --depth=0 --json"),
    ("npm audit", "npm audit --omit=dev --audit-level=high"),
    ("pytest on PYTHONPATH=$PWD", "PYTHONPATH=\"$PWD\" pytest -q tests/tooling -k 'a or b'"),
    ("pytest through env", "env PYTHONPATH=. TESTING=true pytest -q"),
    ("pytest after an export", "export PYTHONPATH=.; pytest -q"),
    ("pytest without a config", "pytest -c /dev/null -p no:cacheprovider tests/tooling"),
    ("the scanner tests", "GITLEAKS_BIN=/opt/gitleaks ACTIONLINT_BIN=/opt/actionlint PYTHONPATH=. "
                          "pytest tests/tooling/test_secret_scan_config.py -rs"),
    ("a plain shell variable", "f=AGENTS.md; wc -l \"$f\""),
    ("a read loop", "git ls-files docs | while read -r f; do wc -l \"$f\"; done"),
    ("a reader outside the repository", "cd /tmp && ls && cat npm-test.log"),
    ("a syntax check in a loop", "for f in frontend/js/*.js; do node --check \"$f\"; done"),
    ("a syntax check through find", "find frontend/js -name '*.js' -exec node --check {} +"),
    ("a node reporter", "node --test --test-reporter=spec scripts/tests/build.test.js"),
    ("a node test name", "npm test -- --test-name-pattern='^chat$'"),
    ("alembic from the root", "PYTHONPATH=. alembic -c server/alembic.ini heads"),
    ("awk with options", "awk -F: -v n=3 '$2 > n {print $1}' docs/API.md"),
    ("sort with options", "sort --check --key=2 docs/API.md"),
    ("sed with another delimiter", "sed -n 's|we w/|e |p' docs/API.md"),
    ("the venv on PATH", "PATH=\"$PWD/server/.venv/bin:$PATH\" pytest -q"),
    ("sed with options", "sed --quiet --expression='1,5p' docs/API.md"),
    ("json.tool", "python3 -m json.tool .claude/settings.json"),
    ("a comment line", "# where are the routes?\ngrep -rn 'APIRouter' server/routes"),
    # A Claude Code mod's gates, which the verifier re-runs (2026-10-13-claude-mods R24).
    ("claude plugin validate", "cd ~/.claude/dev-mods/s/rj-mods && claude plugin validate ."),
    ("claude plugin test", "claude plugin test /tmp/rj-mods"),
    ("claude --version", "claude --version"),
    # What the rules on expansion and scripts leave alone.
    ("files from a loop", "for f in docs/API.md docs/SECURITY.md; do echo \"== $f\"; sed -n 1,3p \"$f\"; done"),
    ("a glob in a loop", "for f in docs/*.md; do wc -l $f; done"),
    ("a file and its history", "for f in a b; do git show HEAD:\"$f\" | head -5; done"),
    ("a file from git", "git diff --name-only | while IFS= read -r f; do wc -l \"$f\"; done"),
    ("a file in a variable", "f=docs/API.md; sed -n 1p \"$f\"; git diff -- $f"),
    ("a base in a variable", "base=origin/main; git diff $base...HEAD --stat"),
    ("a value in an awk option", "n=3; awk -v n=\"$n\" 'NR == n' docs/API.md"),
    ("files from a brace list", "git diff -- docs/{API,SECURITY}.md; sort docs/*.md"),
    ("names into a reader", "find server -name '*.py' -print0 | xargs -0 grep -n x"),
    ("find -exec sed", "find docs -name '*.md' -exec sed -n 1p {} \\;"),
    ("a log in /tmp", "npm test > /tmp/npm.log 2>&1; tail -5 /tmp/npm.log"),
    ("&> in /tmp", "npm test &> /tmp/npm.log"),
    ("git in a directory of the repository", "cd apps/quant && git diff --stat; git -C ../../server log -1"),
    ("a heredoc into a filter", "cat <<'EOF' | grep x\nit's\nEOF"),
    ("apostrophes in comments", "ls # it's here\ncat docs/API.md # it's there"),
    ("a tab in ANSI-C quotes", "awk -F$'\\t' '{print $2}' docs/API.md; cut -d$'\\t' -f1 docs/API.md"),
    ("sed to the end of a path", "sed 's/[^/]*$//' docs/API.md"),
    ("sed with a group and #", "sed -E 's#^(.*)/w#\\1#' docs/API.md"),
    ("sed with a block", "sed -n '/start/,/end/{/skip/d;p}' docs/API.md"),
    ("sed joining lines", "sed ':a;N;$!ba;s/\\n/ /g' docs/API.md"),
    ("sed with a line break", "sed 's/a/x\\\ny/' docs/API.md"),
    ("sed with text", "sed '1i\\\nwe e' docs/API.md"),
    ("sed with several scripts", "sed -e '1d' -e '$d' -e 'y/abc/xyz/' docs/API.md"),
    ("dates", "date -Iseconds; date -d 'yesterday' +%s; date --iso-8601=seconds -u"),
    ("awk comparing", "awk '{ print ($1 > $2) ? \"a|b\" : 2 }' docs/API.md"),
    ("awk with patterns and divisions", "awk '/a|b/ || $2 ~ /[/>]x/ {n++} END {print n/2, n}' docs/API.md"),
    ("awk over lines", "awk '\n/a/ { if ($1 > 5) print $1 }\nEND { print NR }\n' docs/API.md"),
    ("awk reading a file", "awk 'BEGIN { while ((getline l < \"docs/API.md\") > 0) n++; print n }'"),
]


@pytest.mark.parametrize("label,command", REFUSED, ids=[c[0] for c in REFUSED])
def test_read_only_agent_is_refused(label: str, command: str) -> None:
    result = run(command)
    assert result.returncode == 2, f"{label}: expected a refusal, got {result.returncode}"
    assert "is read-only" in result.stderr and "refused:" in result.stderr


def test_the_working_directory_the_call_starts_in_counts(tmp_path: Path) -> None:
    """A session started in `apps/quant/` gives its agents that directory."""
    refused = run("npm test -- -u", cwd=ROOT / "apps" / "quant")
    assert refused.returncode == 2 and "repository root" in refused.stderr
    assert run("ls", cwd=ROOT / "apps" / "quant").returncode == 0
    assert run(f"cd {ROOT} && npm test", cwd=ROOT / "apps" / "quant").returncode == 0
    assert run("npm test", cwd=ROOT / ".claude/worktrees/x").returncode == 0, "a worktree is a checkout"
    assert run("npm test", cwd=tmp_path).returncode == 2
    # A `cd` that fails, or may not have run, leaves it where it was.
    for moves in (f"cd {ROOT} x;", f"cd {ROOT} | cat;", f"cd {ROOT}/nowhere; cd ..;", f"false && cd {ROOT};"):
        assert run(f"{moves} npm test", cwd=ROOT / "apps" / "quant").returncode == 2, moves
    # Each `-C` starts from the one before: this one ends outside the repository.
    assert run("git -C ../.. -C ../.. status", cwd=ROOT / "frontend/js").returncode == 2


@pytest.mark.parametrize("command", VERIFIER_GATES)
def test_verifier_gates_are_allowed(command: str) -> None:
    """Commands the verifier is told to run, verbatim, by its own file or the `testing` skill."""
    told = [ROOT / ".claude/agents/verifier.md", ROOT / ".claude/skills/testing/SKILL.md"]
    assert any(command in path.read_text(encoding="utf-8") for path in told)
    result = run(command, agent="verifier")
    assert result.returncode == 0, result.stderr.strip()


@pytest.mark.parametrize("label,command", ALLOWED, ids=[c[0] for c in ALLOWED])
def test_read_only_agent_can_read(label: str, command: str) -> None:
    result = run(command)
    assert result.returncode == 0, f"{label}: {result.stderr.strip()}"


@pytest.mark.parametrize("agent", [None, "general-purpose"])
def test_other_callers_are_not_judged(agent: str | None) -> None:
    """No agent_type is the main session; general-purpose keeps Write and Edit."""
    assert run("sed -i 's/a/b/' docs/API.md", agent=agent).returncode == 0


@pytest.mark.parametrize("disallowed", ["\n  - Write\n  - Edit", " Write, Edit", " [Write, Edit]"])
def test_read_only_is_derived_from_disallowed_tools(disallowed: str, tmp_path: Path) -> None:
    """A fifth read-only agent is held the moment it exists, in any list form."""
    agents = tmp_path / ".claude" / "agents"
    agents.mkdir(parents=True)
    agents.joinpath("auditor.md").write_text(
        f"---\nname: auditor\ndescription: x\ndisallowedTools:{disallowed}\n---\n", encoding="utf-8")
    agents.joinpath("helper.md").write_text(
        "---\nname: helper\ndescription: x\ndisallowedTools:\n  - NotebookEdit\n---\n", encoding="utf-8")
    assert run("touch x", agent="auditor", root=tmp_path).returncode == 2
    assert run("touch x", agent="helper", root=tmp_path).returncode == 0


def test_every_npm_script_is_classified() -> None:
    """A new package.json script fails here until it is put in one of the sets."""
    guard = load_guard()
    scripts = set(json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["scripts"])
    assert guard.READ_SCRIPTS | guard.WRITE_SCRIPTS == scripts
    assert not guard.READ_SCRIPTS & guard.WRITE_SCRIPTS


def test_every_quant_script_is_classified() -> None:
    guard = load_guard()
    scripts = set(json.loads((ROOT / "apps/quant/package.json").read_text(encoding="utf-8"))["scripts"])
    assert guard.QUANT_READ_SCRIPTS | guard.QUANT_OTHER_SCRIPTS == scripts
    assert not guard.QUANT_READ_SCRIPTS & guard.QUANT_OTHER_SCRIPTS


def test_every_admin_script_is_classified() -> None:
    guard = load_guard()
    scripts = set(json.loads((ROOT / "apps/admin/package.json").read_text(encoding="utf-8"))["scripts"])
    assert guard.ADMIN_READ_SCRIPTS | guard.ADMIN_OTHER_SCRIPTS == scripts
    assert not guard.ADMIN_READ_SCRIPTS & guard.ADMIN_OTHER_SCRIPTS


def test_every_app_script_is_classified() -> None:
    """Hunter and the Portfolio were missing, so the verifier could not run their gates."""
    guard = load_guard()
    apps = {path.parent.relative_to(ROOT).as_posix(): set(json.loads(path.read_text(encoding="utf-8"))["scripts"])
            for path in ROOT.glob("apps/*/package.json")}
    assert set(guard.APP_READ_SCRIPTS) == set(apps)
    for app, scripts in apps.items():
        assert guard.APP_READ_SCRIPTS[app] | {"dev", "preview", "test:watch"} == scripts, app


def test_every_shelf_script_is_classified() -> None:
    guard = load_guard()
    scripts = set(json.loads((ROOT / "apps/shelf/package.json").read_text(encoding="utf-8"))["scripts"])
    assert guard.SHELF_READ_SCRIPTS | guard.SHELF_OTHER_SCRIPTS == scripts
    assert not guard.SHELF_READ_SCRIPTS & guard.SHELF_OTHER_SCRIPTS


def test_an_error_after_identification_refuses(monkeypatch: pytest.MonkeyPatch,
                                               capsys: pytest.CaptureFixture[str]) -> None:
    """Only exit 2 blocks, and a traceback exits 1: an error must not wave the command through."""
    guard = load_guard()

    def broken(command: str, root: Path, cwd: object = None) -> str | None:
        raise RuntimeError("boom")

    monkeypatch.setattr(guard, "refusal", broken)
    monkeypatch.setenv("CLAUDE_PROJECT_DIR", str(ROOT))
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(
        {"agent_type": AGENT, "tool_input": {"command": "ls"}})))
    with pytest.raises(SystemExit) as exit_info:
        guard.main()
    assert exit_info.value.code == 2
    assert "could not check it" in capsys.readouterr().err


def test_malformed_payload_is_passed() -> None:
    """As in protect-bash-writes.py: a harness change must not block the main session."""
    result = subprocess.run([sys.executable, str(GUARD)], input="not json",
                            cwd=ROOT, capture_output=True, text=True)
    assert result.returncode == 0


@pytest.mark.parametrize("guard", ["readonly-bash.py", "protect-bash-writes.py"])
def test_a_broken_parser_refuses_rather_than_passing(guard: str, tmp_path: Path) -> None:
    """The shared parser is imported above the guard's own try, so a bad edit
    to it used to exit 1 - non-blocking - and every command ran unchecked
    (20260928-CS3). The guards put their own directory first on sys.path, so
    a copy beside a broken _bash_targets.py is the only way to break it."""
    hooks = tmp_path / ".claude" / "hooks"
    hooks.mkdir(parents=True)
    (hooks / guard).write_text((ROOT / ".claude/hooks" / guard).read_text(encoding="utf-8"), encoding="utf-8")
    (hooks / "_bash_targets.py").write_text("raise SyntaxError('broken on purpose')\n", encoding="utf-8")
    agents = tmp_path / ".claude" / "agents"
    agents.mkdir()
    (agents / f"{AGENT}.md").write_text((ROOT / ".claude/agents" / f"{AGENT}.md").read_text(encoding="utf-8"),
                                        encoding="utf-8")

    def fire(agent: str | None) -> subprocess.CompletedProcess[str]:
        payload: dict = {"tool_name": "Bash", "tool_input": {"command": "ls"}}
        if agent:
            payload["agent_type"] = agent
        return subprocess.run([sys.executable, str(hooks / guard)], input=json.dumps(payload),
                              cwd=tmp_path, capture_output=True, text=True,
                              env={"PATH": "/usr/bin:/bin:/usr/local/bin", "CLAUDE_PROJECT_DIR": str(tmp_path)})

    assert fire(AGENT).returncode == 2
    if guard == "readonly-bash.py":
        assert fire(None).returncode == 0, "the main session is never judged"


def test_a_read_only_agent_gets_no_powershell(tmp_path: Path) -> None:
    """This guard lexes POSIX shell, so it refuses rather than vouch for a
    PowerShell command (20260928-CS2); Bash covers everything a reviewer runs."""
    payload = {"tool_name": "PowerShell", "tool_input": {"command": "Get-ChildItem"}, "agent_type": AGENT}
    result = subprocess.run([sys.executable, str(GUARD)], input=json.dumps(payload), cwd=ROOT,
                            capture_output=True, text=True,
                            env={"PATH": "/usr/bin:/bin:/usr/local/bin", "CLAUDE_PROJECT_DIR": str(ROOT)})
    assert result.returncode == 2
