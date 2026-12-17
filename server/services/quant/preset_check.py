"""The freeze-time preset check (R136; spec "P1", item 9).

    python -m server.services.quant.preset_check [--preset KEY] [--template KEY] [--tickers A,B,...]

Read-only. Judges each frozen list preset, against every template it fits, the
way Create and the wizard's Universe step do (`deployments.check_universe`):
blocking refusals, warnings apart, each with its code and rule family, and -
when the preset is refused over named tickers only and the rest passes - the
list "use this preset without the refused tickers" would create (R137).
`--tickers` judges a typed list the same way against `--template` (or every
template that takes a list), which is how the owner confirms a list he means
to use before he creates anything.

Run it when a preset is frozen and whenever the reference is refreshed: a
preset is never edited, so one the rules now refuse is reported here, and the
owner either derives a list from it or freezes a new key. One JSON line per
check; `rules` gives each rule family `passed`, `warned` or `refused` over the
list (`broker: warned` while a fund has not been checked at the broker).

Exit 0 when nothing checked is refused, 1 when anything is, 2 on a usage
error. Writes nothing, and runs only under the `__main__` guard: importing
this module opens nothing.
"""

import argparse
import asyncio
import json
import sys
from typing import Callable, Optional, Sequence, get_args

from pydantic import ValidationError

from server.quant_worker.catalog import registry
from server.schemas.quant import TickerIssue, TickerRule, UniverseCheckIn
from server.services.quant import presets

RULE_FAMILIES: tuple[str, ...] = get_args(TickerRule)


def _issue(i: TickerIssue) -> dict:
    return {"ticker": i.ticker, "code": i.code, "rule": i.rule}


def rule_status(refusals: Sequence[TickerIssue], warnings: Sequence[TickerIssue]) -> dict[str, str]:
    """Every rule family: `refused` if any member is refused by it, else `warned`, else `passed`."""
    refused = {i.rule for i in refusals}
    warned = {i.rule for i in warnings}
    return {rule: "refused" if rule in refused else "warned" if rule in warned else "passed"
            for rule in RULE_FAMILIES}


def _line(preset: Optional[str], template: str, out) -> dict:
    derivable = out.derivable
    return {
        "preset": preset, "template": template, "valid": out.valid, "tickers": len(out.tickers),
        "refusals": [_issue(i) for i in out.refusals], "warnings": [_issue(i) for i in out.warnings],
        "rules": rule_status(out.refusals, out.warnings),
        "derivable": None if derivable is None else {
            "drop": derivable.drop, "tickers": derivable.tickers,
            "dropped": [{"ticker": d.ticker, "code": d.code, "rule": d.rule,
                         "median_dollar_volume": d.median_dollar_volume, "sessions": d.sessions}
                        for d in derivable.dropped],
            "rules": rule_status([], derivable.warnings)},
        "reference_as_of": None if out.reference_as_of is None else out.reference_as_of.isoformat(),
    }


async def check(db, *, preset_keys: Optional[Sequence[str]] = None, template: Optional[str] = None,
                tickers: Optional[Sequence[str]] = None) -> list[dict]:
    """One line per (list preset, fitting template), or per list template for `tickers`."""
    from server.services.quant.deployments import check_universe  # the API's own rules, at call time

    lines: list[dict] = []
    if tickers is not None:
        templates = [template] if template else [
            key for key in registry.TEMPLATES if registry.spec(key).universe_kind in ("list", "rule_or_list")]
        for key in templates:
            out = await check_universe(db, UniverseCheckIn(
                template=key, universe={"kind": "custom", "tickers": list(tickers)}))
            lines.append(_line(None, key, out))
        return lines
    for preset in presets.PRESETS.values():
        if preset.kind != "list" or (preset_keys and preset.key not in preset_keys):
            continue
        for key in preset.templates():
            if template and key != template:
                continue
            out = await check_universe(db, UniverseCheckIn(
                template=key, universe={"kind": "preset", "preset": preset.key}))
            lines.append(_line(preset.key, key, out))
    return lines


def _arguments(argv: Optional[Sequence[str]]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="python -m server.services.quant.preset_check",
        description="Judge the frozen list presets (or a typed list) against the instrument reference. Read-only.",
    )
    lists = sorted(key for key, p in presets.PRESETS.items() if p.kind == "list")
    parser.add_argument("--preset", action="append", choices=lists, dest="presets",
                        help="only this preset (repeatable)")
    parser.add_argument("--template", choices=list(registry.TEMPLATES), help="only this template")
    parser.add_argument("--tickers", help="a comma-separated list to judge instead of the presets")
    arguments = parser.parse_args(argv)
    if arguments.tickers is not None:
        if arguments.presets:
            parser.error("--tickers and --preset are exclusive")
        arguments.tickers = [t.strip() for t in arguments.tickers.split(",") if t.strip()]
        if not arguments.tickers:
            parser.error("--tickers needs at least one ticker")
        if arguments.template and registry.spec(arguments.template).universe_kind == "rule":
            parser.error(f"{arguments.template} takes the rule universe, not a ticker list")
    return arguments


async def _run(session_factory: Callable, arguments: argparse.Namespace) -> list[dict]:
    async with session_factory() as db:
        return await check(db, preset_keys=arguments.presets, template=arguments.template,
                           tickers=arguments.tickers)


def main(argv: Optional[Sequence[str]] = None, session_factory: Optional[Callable] = None) -> int:
    arguments = _arguments(argv)
    if session_factory is None:
        # The API's own session factory and environment; imported here so that importing
        # this module opens nothing.
        from server.db.database import AsyncSessionLocal

        session_factory = AsyncSessionLocal
    try:
        lines = asyncio.run(_run(session_factory, arguments))
    except ValidationError:
        # Only a typed ticker can fail the schema: the presets are frozen and valid.
        print("invalid_tickers: each ticker is 1-16 letters, digits, '.' or '-'", file=sys.stderr)
        return 2
    for line in lines:
        print(json.dumps(line, sort_keys=True))
    return 1 if any(not line["valid"] for line in lines) else 0


if __name__ == "__main__":
    sys.exit(main())
