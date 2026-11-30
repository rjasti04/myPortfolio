"""Walk-forward stability (intent §7, B2 "Stability"; the `walk_forward` gate).

No template parameter is fitted by default (§7: the published defaults are
used as they are), so there is nothing to re-estimate between windows and a
walk-forward is the run's own consecutive out-of-sample windows:

- **Scheme:** an expanding "train" span of `warmup_sessions` (default 756, 36
  months) from the run's first row, then consecutive, non-overlapping test
  windows of `test_sessions` (default 252, 12 months) to the end; a final
  partial window shorter than half a test window is dropped. Because nothing
  is fitted, every test window's returns are out of sample by construction -
  the strategy at each session saw only data up to that session (R21).
- **Per window:** the annualised Sharpe of net daily returns in excess of cash.
- **Gate input:** `oos_positive_share` = share of windows with Sharpe > 0
  (None, which fails the gate, when the run is too short for one window).

**Purged K-fold** (López de Prado) is for a fitted parameter: it is not run
here, because none is fitted. If a later template fits one, it needs its own
step; there is no stub.
"""

from __future__ import annotations

from typing import Any, Optional

import numpy as np

from server.quant_worker.engine import metrics
from server.quant_worker.engine.result import SimResult

WARMUP_SESSIONS = 756
TEST_SESSIONS = 252
SCHEME = "expanding train after a 36-month warm-up, consecutive 12-month out-of-sample windows (nothing fitted)"


def windows(n: int, *, warmup_sessions: int = WARMUP_SESSIONS, test_sessions: int = TEST_SESSIONS) -> list[tuple[int, int]]:
    """(start, stop) row ranges of the test windows over `n` daily returns (stop exclusive)."""
    if warmup_sessions < 0 or test_sessions < 2:
        raise ValueError("need warmup_sessions >= 0 and test_sessions >= 2")
    out = []
    start = warmup_sessions
    while start < n:
        stop = min(start + test_sessions, n)
        if stop - start >= max(2, test_sessions // 2):
            out.append((start, stop))
        start = stop
    return out


def walk_forward(result: SimResult, cash_returns: Optional[Any] = None, *, warmup_sessions: int = WARMUP_SESSIONS,
                 test_sessions: int = TEST_SESSIONS) -> dict[str, Any]:
    """`diagnostics["walkforward"]` for one run (module docstring). `cash_returns` aligns
    row for row with `result.returns`."""
    r = np.asarray(result.returns, dtype=float)[1:]
    if cash_returns is not None:
        r = r - np.asarray(cash_returns, dtype=float)[1:]
    sessions = np.asarray(result.sessions).astype("datetime64[D]")[1:]
    rows = []
    for start, stop in windows(r.size, warmup_sessions=warmup_sessions, test_sessions=test_sessions):
        segment = r[start:stop]
        rows.append({
            "train_start": str(sessions[0]), "train_end": str(sessions[start - 1]) if start > 0 else None,
            "test_start": str(sessions[start]), "test_end": str(sessions[stop - 1]),
            "n_sessions": int(stop - start), "sharpe": metrics.sharpe(segment),
        })
    sharpes = [w["sharpe"] for w in rows]
    positive = sum(1 for s in sharpes if s == s and s > 0)  # NaN (no variance) is not positive
    return metrics.jsonable({
        "scheme": SCHEME,
        "warmup_sessions": warmup_sessions,
        "test_sessions": test_sessions,
        "fitted_parameters": [],
        "purged_kfold": "not run: no parameter is fitted",
        "n_windows": len(rows),
        "oos_positive_share": positive / len(rows) if rows else None,
        "windows": rows,
    })
