"""What a simulation returns: the contract between the simulator and the metrics,
validation and monitoring code (R24, R28).

Indices: every per-session array covers the simulated window only, row 0 being
the first simulated session; `start` is that session's index in the panel.
Weights and returns are fractions of the deployment's (or the combined book's)
NAV. Dollars are in the run's `initial_nav` units.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional

import numpy as np


@dataclass(frozen=True)
class RoundTrip:
    """One position from entry to exit (T2/T3 trade-order bootstrap, B2; holding periods)."""

    column: int
    entry_idx: int  # panel session index of the entry fill
    exit_idx: int  # panel session index of the exit fill (the last session if still open)
    ret: float  # simple return of the position over the trip, after costs
    open: bool = False


@dataclass
class SimResult:
    """One run of one deployment (or a combined book, R40).

    Identities the tests hold:
    - `returns[i] == nav[i] / nav[i-1] - 1` (row 0 is 0);
    - `gross_returns == returns + cost_returns` (before-cost returns on the same trades);
    - R24: `frictionless_nav[-1] - nav[-1] == Σ_i costs[i] · cash[end] / cash[i]`, the
      frictionless NAV being the same share trades with no costs (= Σ costs when
      the cash index is flat).
    """

    start: int  # panel session index of row 0
    sessions: np.ndarray  # datetime64[D] (T',)
    nav: np.ndarray  # (T',) after costs, at each close
    returns: np.ndarray  # (T',) daily net returns
    frictionless_nav: np.ndarray  # (T',)
    gross_returns: np.ndarray  # (T',)
    costs: np.ndarray  # (T',) dollars paid that session
    cost_returns: np.ndarray  # (T',) costs[i] / nav[i-1]
    cost_breakdown: dict[str, np.ndarray]  # "spread", "impact", "fees", "borrow" -> (T',) dollars
    weights: np.ndarray  # (T', N) end-of-session weights per panel column
    cash_weight: np.ndarray  # (T',) the safe asset / idle cash
    gross_exposure: np.ndarray  # (T',) Σ|w|
    traded_notional: np.ndarray  # (T',) Σ|fill $|
    turnover: np.ndarray  # (T',) traded_notional / nav at the previous close
    # Per signal day (panel index -> (N,)): the template's targets and its `signal`.
    targets: dict[int, np.ndarray] = field(default_factory=dict)
    signals: dict[int, np.ndarray] = field(default_factory=dict)
    round_trips: list[RoundTrip] = field(default_factory=list)
    # Risk-layer and data-guard events (stop fired, ladder step, clip and carry,
    # frozen symbol, delisting) as small dicts with a panel `idx` and a `kind`.
    events: list[dict[str, Any]] = field(default_factory=list)
    # Per-deployment results inside a combined run (R40), keyed by deployment name.
    components: dict[str, "SimResult"] = field(default_factory=dict)
    config_hash: Optional[str] = None
    notes: dict[str, Any] = field(default_factory=dict)

    @property
    def end(self) -> int:
        """Panel session index of the last row."""
        return self.start + int(self.nav.shape[0]) - 1
