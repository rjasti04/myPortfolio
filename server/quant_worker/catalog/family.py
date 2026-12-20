"""The trial family key (R30), standard library only.

The worker counts trials, pins backtest windows and spends the one-time holdout
per family; the API names the holdout a family has used (R141). Both read the
key here, so they cannot drift: `engine/research.py` re-exports it, and this
module, like `base.py`, `params.py` and `registry.py`, imports no NumPy, Polars
or DuckDB.
"""

import json
from typing import Any, Iterable, Optional


def family_key(template: str, universe_kind: str, universe_preset: Optional[str], tickers: Iterable[str],
               universe: Any) -> str:
    """The trial family (R30): template + preset key, else template + sorted ticker set,
    else (a custom rule) template + the universe's canonical JSON."""
    if universe_kind == "preset" and universe_preset:
        return f"{template}|preset:{universe_preset}"
    names = sorted({str(t) for t in tickers or ()})
    if names:
        return f"{template}|custom:{','.join(names)}"
    return f"{template}|rule:{json.dumps(universe, sort_keys=True, separators=(',', ':'), default=str)}"
