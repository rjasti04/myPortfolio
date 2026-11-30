"""The risk layer shared by the backtest and the live cycle (intent §9-§10, C1-C2; R27, R60, R64).

Pure functions and small frozen dataclasses over NumPy arrays - no I/O, no
clock, no database, no randomness - so the simulator (`engine/simulator.py`)
and PR 4's live cycle run the *same* code on the same numbers:

- `limits.py`: the three dollar layers (deployment, global, env ceilings),
  clip-and-carry, the daily cap, refusal of increases beyond the caps
  (§9 "Dollar limits", R60);
- `thresholds.py`: the per-deployment §10 thresholds - position stops,
  trailing stops, re-entry, the drawdown ladder, daily loss, realised-vol
  scaling, `breakdown_multiple` and `active_breakdown` (R64);
- `budgets.py`: `min(1, budget_vol / ex-ante vol)` with the ex-ante vol from
  an EWMA covariance, span 125 (C1 step 3, C2).

PR 4 step 16 extends this package (clusters, portfolio limits, account
triggers); it does not fork it. Callers import the modules and call through
the module attribute (`limits.clip_order(...)`), so a test can spy on them
(`test_quant_engine.py::test_simulator_shares_live_risk_code`).
"""
