"""The risk layer shared by the backtest and the live cycle (intent §9-§11, C1-C2; R27, R59-R66).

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

PR 4 (step 16) extends the package for the live cycle; it does not fork it:

- `netting.py`: one order per permaticker from the deployments' intents, the
  internal cross between opposite intents, and fill allocation exact to 1e-8
  shares (R59);
- `clusters.py`: C1's correlation clusters, equal budgets per cluster, risk
  contributions, cluster risk parity, the 1/sqrt(k) correlation rule and the
  drift trigger for a re-allocation *proposal* (R61);
- `portfolio.py`: every C2 position and exposure limit on the netted combined
  book, stress replay and the gap scenario (R62);
- `account.py`: §9's account triggers - reduce-only, kill switch, budget
  multipliers with the 21-day hold, de-gross, one cluster (R63);
- `risk.py`: the live wrappers over `thresholds.py` and `budgets.py` -
  position stops, re-entry, deployment scale and pause reasons (R64),
  protective exits (R65) and the kill switch's effect on open orders (R66);
- `policy.py`: the standard-library constants the API shares (PR 3).

Callers import the modules and call through the module attribute
(`limits.clip_order(...)`), so a test can spy on them
(`test_quant_engine.py::test_simulator_shares_live_risk_code`). This file
imports nothing, so `from server.quant_worker.alloc import policy` stays free
of NumPy for the API.
"""
