"""The cycle's market data: the panel seam, the corporate-action seam, and what the
risk layer reads off the panel.

- `PanelLoader = (snapshot, versions) -> Panel`. The default (`lake_panel_loader`)
  opens the snapshot's lake version (`research.open_lake`) and builds the panel
  the research jobs build - the versions' tickers plus the benchmarks, from the
  calendar's first session to the snapshot's - so live signals are computed on
  the same history a backtest of the same version sees. Blocking: the runner
  calls it in a thread.
- `ActionsLoader = (snapshot, start, end) -> list[CorporateAction]` for actions
  dated in (start, end]. The default reads the lake's ACTIONS dataset. The
  vendor's `value` semantics are an assumption to confirm (intent §20): a
  split's value is new shares per old share; a spin-off's contraticker is the
  child and its value child shares per parent share; a merger or acquisition is
  treated as a cash merger at `value` per share, and a delisting as a cash exit
  whose amount comes from the broker's cash activity. A stock-for-stock merger
  read as cash leaves the broker holding a symbol the ledger does not, which
  reconciliation freezes - it fails closed.
"""

from __future__ import annotations

import datetime as dt
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional, Sequence

import numpy as np

from server.quant_worker.alloc import portfolio
from server.quant_worker.catalog.context import OK, Panel
from server.quant_worker.catalog import primitives
from server.quant_worker.engine.research import BENCHMARK_TICKERS, SnapshotInfo, VersionInfo

SPLIT = "split"
SPINOFF = "spinoff"
CASH_MERGER = "cash_merger"
DELISTING = "delisting"
ACTION_KINDS = (SPLIT, SPINOFF, CASH_MERGER, DELISTING)
ADV_WINDOW = 20

PanelLoader = Callable[[SnapshotInfo, Sequence[VersionInfo]], Panel]


@dataclass(frozen=True)
class CorporateAction:
    """One corporate action that moves a held quantity (Q8)."""

    permaticker: int
    symbol: str
    on: dt.date
    kind: str
    ratio: Optional[float] = None  # split: new shares per old; spin-off: child shares per parent share
    child_permaticker: Optional[int] = None
    child_symbol: Optional[str] = None
    cash_per_share: Optional[float] = None

    def __post_init__(self) -> None:
        if self.kind not in ACTION_KINDS:
            raise ValueError(f"unknown corporate action kind {self.kind!r}")


ActionsLoader = Callable[[SnapshotInfo, dt.date, dt.date], list[CorporateAction]]


def lake_panel_loader(data_dir: Path) -> PanelLoader:
    def load(snapshot: SnapshotInfo, versions: Sequence[VersionInfo]) -> Panel:
        import polars as pl

        from server.quant_worker.data.calendar import load_calendar
        from server.quant_worker.engine import research
        from server.quant_worker.engine.panel import build_panel
        from server.quant_worker.engine.scratch import Scratch

        lake = research.open_lake(data_dir, snapshot)
        cal = load_calendar(lake)
        tickers: list[str] = []
        for v in versions:
            tickers.extend(t for t in v.tickers if t not in tickers)
        if lake.has("tickers"):
            found = set(lake.scan("tickers").filter(pl.col("ticker").is_in(list(BENCHMARK_TICKERS)))
                        .select("ticker").collect()["ticker"].to_list())
            tickers.extend(t for t in BENCHMARK_TICKERS if t in found and t not in tickers)
        classes: dict[str, str] = {}
        for v in versions:
            if isinstance(v.universe, dict) and isinstance(v.universe.get("asset_classes"), dict):
                classes.update({str(k): str(c) for k, c in v.universe["asset_classes"].items()})
        return build_panel(lake, start=cal.sessions[0], end=snapshot.session_date, tickers=tickers,
                           rule_universe=any(v.rule_universe for v in versions), asset_classes=classes,
                           snapshot_id=str(snapshot.id), calendar=cal, scratch=Scratch.for_data_dir(data_dir))
    return load


def lake_actions_loader(data_dir: Path) -> ActionsLoader:
    def load(snapshot: SnapshotInfo, start: dt.date, end: dt.date) -> list[CorporateAction]:
        import polars as pl

        from server.quant_worker.data import sharadar
        from server.quant_worker.engine import research

        lake = research.open_lake(data_dir, snapshot)
        frame = lake.read_or_none("actions")
        if frame is None or frame.is_empty():
            return []
        frame = frame.filter((pl.col("date") > start) & (pl.col("date") <= end))
        live: dict[str, int] = {}
        if lake.has("tickers"):
            tick = lake.read("tickers")
            if "is_delisted" in tick.columns:
                tick = tick.sort("is_delisted")
            for row in tick.select("ticker", "permaticker").iter_rows():
                live.setdefault(str(row[0]), int(row[1]))
        out = []
        for row in frame.iter_rows(named=True):
            code = str(row.get("action") or "").lower()
            value = row.get("value")
            perma = int(row["permaticker"])
            symbol = str(row.get("ticker") or "")
            if code == "split" and value:
                out.append(CorporateAction(perma, symbol, row["date"], SPLIT, ratio=float(value)))
            elif code in ("spinoff", "spinoffdividend") and row.get("contraticker"):
                child = str(row["contraticker"])
                out.append(CorporateAction(perma, symbol, row["date"], SPINOFF, ratio=None if value is None else float(value),
                                           child_permaticker=live.get(child), child_symbol=child))
            elif code in sharadar.MERGER_ACTIONS:
                out.append(CorporateAction(perma, symbol, row["date"], CASH_MERGER,
                                           cash_per_share=None if value is None else float(value)))
            elif code in sharadar.PERFORMANCE_DELIST_ACTIONS | sharadar.UNKNOWN_DELIST_ACTIONS:
                out.append(CorporateAction(perma, symbol, row["date"], DELISTING))
        return out
    return load


# --- what the risk layer reads off the panel ------------------------------------------------------------------


class PanelView:
    """The panel at the snapshot's last session `t`, keyed by permaticker."""

    def __init__(self, panel: Panel):
        self.panel = panel
        self.t = panel.n_sessions - 1
        self.col = {int(p): i for i, p in enumerate(panel.permatickers)}
        self._returns: Optional[np.ndarray] = None

    @property
    def session(self) -> dt.date:
        return self.panel.session_date(self.t)

    def close_unadj(self, permaticker: int, t: Optional[int] = None) -> Optional[float]:
        """The official (unadjusted) close of the symbol at `t` (default: the last session)."""
        col = self.col.get(int(permaticker))
        if col is None:
            return None
        value = float(self.panel.close_unadj[self.t if t is None else t, col])
        return value if math.isfinite(value) and value > 0 else None

    def ticker(self, permaticker: int) -> Optional[str]:
        col = self.col.get(int(permaticker))
        return None if col is None else self.panel.tickers[col]

    def status_ok(self) -> np.ndarray:
        return primitives.status(self.panel, self.t) == OK

    def simple_returns(self) -> np.ndarray:
        """Adjusted daily returns, NaN as 0 (the simulator's convention)."""
        if self._returns is None:
            close = self.panel.close
            out = np.zeros(close.shape)
            with np.errstate(invalid="ignore", divide="ignore"):
                out[1:] = close[1:] / close[:-1] - 1.0
            out[~np.isfinite(out)] = 0.0
            self._returns = out
        return self._returns

    def adv(self, permaticker: int) -> Optional[float]:
        col = self.col.get(int(permaticker))
        if col is None:
            return None
        lo = max(0, self.t - ADV_WINDOW + 1)
        dollar = self.panel.close_unadj[lo:self.t + 1, col] * self.panel.volume[lo:self.t + 1, col]
        dollar = dollar[np.isfinite(dollar)]
        return float(dollar.mean()) if dollar.size else None

    def atr_unadj(self, permaticker: int, window: int) -> Optional[float]:
        """ATR on the adjusted series, put on the official close's basis at `t`."""
        from server.quant_worker.alloc import thresholds

        col = self.col.get(int(permaticker))
        if col is None:
            return None
        p = self.panel
        atr = thresholds.average_true_range(p.high[:, col:col + 1], p.low[:, col:col + 1], p.close[:, col:col + 1],
                                            window)[self.t, 0]
        close, unadj = float(p.close[self.t, col]), float(p.close_unadj[self.t, col])
        if not (math.isfinite(atr) and math.isfinite(close) and close > 0 and math.isfinite(unadj)):
            return None
        return float(atr) * unadj / close

    def symbol_info(self, permaticker: int) -> portfolio.SymbolInfo:
        col = self.col.get(int(permaticker))
        if col is None:
            return portfolio.SymbolInfo(adv=None)
        cls = self.panel.asset_class[col]
        asset_class = {"equity": "equity", "real_estate": "equity", "commodity": "commodity", "bond": "fixed_income",
                       "cash": "cash"}.get(cls, "other")
        kind = "broad_etf" if bool(self.panel.is_etf[col]) else "stock"
        return portfolio.SymbolInfo(kind=kind, asset_class=asset_class, sector=self.panel.sector[col],
                                    adv=self.adv(permaticker))

    def stress_scenarios(self, permatickers: Sequence[int]) -> dict[str, dict[int, float]]:
        """Each `portfolio.STRESS_WINDOWS` window the panel covers: each symbol's return over it."""
        sessions = self.panel.sessions[: self.t + 1].astype("datetime64[D]")
        out: dict[str, dict[int, float]] = {}
        for name, (lo, hi) in portfolio.STRESS_WINDOWS.items():
            mask = (sessions >= np.datetime64(lo, "D")) & (sessions <= np.datetime64(hi, "D"))
            rows = np.nonzero(mask)[0]
            if rows.size < 2:
                continue
            returns: dict[int, float] = {}
            for p in permatickers:
                col = self.col.get(int(p))
                if col is None:
                    continue
                a, b = float(self.panel.close[rows[0], col]), float(self.panel.close[rows[-1], col])
                if math.isfinite(a) and math.isfinite(b) and a > 0:
                    returns[int(p)] = b / a - 1.0
            if returns:
                out[name] = returns
        return out
