#!/usr/bin/env python3
"""One pull request's state and checks, in a few lines.

    python3 scripts/pr_status.py [number]

With no number it takes the open pull request of the current branch. It only reads,
through `gh api` (REST), which also works where `gh pr` is refused.

Exit codes: 0 every check and workflow finished and none failed, 1 one failed, 2 the pull
request or its checks could not be read, 3 one has not finished or no check has started.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from collections import Counter
from urllib.parse import quote

PASSED, FAILED, UNREADABLE, UNFINISHED = 0, 1, 2, 3
GOOD = {"success", "neutral", "skipped"}
PER_PAGE = 100
# These workflows test the pull request's own code. One started by another event is the
# repository's automation: shown when it goes wrong, but not a check that failed.
CODE_EVENTS = {"pull_request", "push"}
# A title, a branch or a check's name is written by whoever opened the pull request.
CONTROL = re.compile(
    r"[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]"
)


class Unreadable(Exception):
    """GitHub, git or `gh` did not give an answer."""


def clean(text: object, limit: int = 120) -> str:
    return CONTROL.sub(" ", str(text or ""))[:limit]


def output(*command: str) -> str:
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise Unreadable(f"{command[0]}: {error}") from error
    if result.returncode != 0:
        detail = (result.stderr.strip() or result.stdout.strip() or "no message").splitlines()[-1]
        raise Unreadable(f"{command[0]}: {clean(detail.removeprefix(f'{command[0]}: '), 300)}")
    return result.stdout


def api(path: str) -> dict | list:
    try:
        return json.loads(output("gh", "api", path))
    except json.JSONDecodeError as error:
        raise Unreadable(f"gh api {clean(path)}: not JSON") from error


def repository() -> str:
    """owner/name, from the last two parts of the origin's address in any of its forms."""
    url = output("git", "remote", "get-url", "origin").strip()
    match = re.search(r"[/:]([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", url)
    if not match:
        raise Unreadable("the origin remote names no repository")
    return f"{match[1]}/{match[2]}"


def pull_request(repo: str, number: int | None) -> dict:
    if number is not None:
        return api(f"repos/{repo}/pulls/{number}")
    branch = output("git", "branch", "--show-current").strip()
    if not branch:
        raise Unreadable("no branch is checked out: give the pull request's number")
    found = api(f"repos/{repo}/pulls?state=open&head={repo.split('/')[0]}:{quote(branch)}")
    if not found:
        raise Unreadable(f"no open pull request for {clean(branch)}")
    # The list leaves out whether it can be merged.
    return api(f"repos/{repo}/pulls/{found[0]['number']}")


def every(path: str, key: str) -> list[dict]:
    """Every item of a listing. Paged by hand: `--paginate` can stop after the first page
    without saying so."""
    items: list[dict] = []
    for page in range(1, 11):
        batch = api(f"{path}{'&' if '?' in path else '?'}per_page={PER_PAGE}&page={page}")[key]
        items += batch
        if len(batch) < PER_PAGE:
            return items
    raise Unreadable(f"more than 1,000 {key}")


def workflow_runs(repo: str, sha: str, runs: list[dict]) -> list[dict]:
    """The commit's workflow runs. GitHub now and then leaves some out of this list; a check
    names the run it belongs to, so one that is missing shows it."""
    flows = every(f"repos/{repo}/actions/runs?head_sha={sha}", "workflow_runs")
    links = [re.search(r"/actions/runs/(\d+)", run.get("details_url") or "") for run in runs]
    if {int(link[1]) for link in links if link} - {flow["id"] for flow in flows}:
        raise Unreadable("GitHub's list of workflow runs is incomplete: try again")
    return flows


def report(pull: dict, runs: list[dict], workflows: list[dict]) -> tuple[list[str], int]:
    """`workflows` holds what the check runs cannot show: a job that waits for another has no
    check run yet, and a workflow that never started has none at all. Check suites would not
    do: an installed app that runs nothing leaves one queued for good."""
    state = "merged" if pull.get("merged") else clean(pull["state"]) + (", draft" if pull.get("draft") else "")
    lines = [
        f"#{clean(pull['number'])} {clean(pull['title'])}",
        f"{state} | {clean(pull['head']['ref'])} -> {clean(pull['base']['ref'])} | "
        f"{clean(pull['head']['sha'], 7)} | mergeable: {clean(pull.get('mergeable_state') or 'unknown')}",
    ]
    done = [run for run in runs if run["status"] == "completed"]
    waiting = [run for run in runs if run["status"] != "completed"]
    waiting = waiting or [flow for flow in workflows if flow["status"] != "completed"]
    newest: dict[tuple, dict] = {}
    for flow in workflows:  # newest first, so a run that was replaced does not count
        newest.setdefault((flow["workflow_id"], flow["event"]), flow)
    bad = [flow for flow in newest.values() if flow["status"] == "completed" and flow["conclusion"] not in GOOD]
    failed = [run for run in done if run["conclusion"] not in GOOD]
    failed += [flow | {"name": f"workflow {flow['name']}", "details_url": flow.get("html_url")}
               for flow in bad if flow["event"] in CODE_EVENTS]
    tally = Counter(clean(run["conclusion"]) for run in done)
    if waiting:
        tally["not finished"] = len(waiting)
    lines.append("checks: " + (", ".join(f"{count} {name}" for name, count in tally.most_common()) or "none yet"))
    lines += [f"  {clean(run['conclusion'])}: {clean(run['name'])}  {clean(run.get('details_url'), 200)}" for run in failed]
    lines += [f"  {clean(run['status'])}: {clean(run['name'])}" for run in waiting]
    lines += [f"  not a check of this code, {clean(flow['conclusion'])}: workflow {clean(flow['name'])}"
              for flow in bad if flow["event"] not in CODE_EVENTS]
    if failed:
        return lines, FAILED
    return lines, UNFINISHED if waiting or not runs else PASSED


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="One pull request's state and checks.")
    parser.add_argument("number", nargs="?", type=int, help="default: the current branch's open pull request")
    number = parser.parse_args(argv).number
    try:
        repo = repository()
        pull = pull_request(repo, number)
        sha = pull["head"]["sha"]
        runs = every(f"repos/{repo}/commits/{sha}/check-runs", "check_runs")
        lines, code = report(pull, runs, workflow_runs(repo, sha, runs))
    except Unreadable as error:
        print(f"pr_status: {error}", file=sys.stderr)
        return UNREADABLE
    except (KeyError, TypeError) as error:
        print(f"pr_status: GitHub's answer is not in the expected form ({error!r})", file=sys.stderr)
        return UNREADABLE
    print("\n".join(lines))
    return code


if __name__ == "__main__":
    sys.exit(main())
