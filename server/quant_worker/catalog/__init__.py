"""The strategy catalog: six reviewed templates (intent §6, Appendix A; R17-R20).

Templates are code, never uploaded. Each is three pieces:

- a `TemplateSpec` in `registry.py` - key, family, universe kind, list bounds,
  schedule, warm-up, optional rules, edge source and failure regimes;
- a Pydantic parameter model in `params.py` - published defaults, bounds, and
  the 18 optional exits and filters, off by default;
- a strategy module (`trend_ensemble.py` ... `residual_momentum.py`) that turns
  point-in-time data, parameters and the deployment's state into target weights.

`base.py`, `params.py`, `registry.py` and `family.py` (the trial family key,
R30) import no NumPy, Polars or DuckDB, so
the API (PR 3) can read the catalog and validate parameters without loading
the numerics; `registry.strategy()` imports a strategy module lazily, and only
the worker calls it. `context.py` (the data contract between the engine and a
strategy) and `primitives.py` (Appendix A0) are the worker's.

One code path: the backtest simulator and the live cycle call the same
`Strategy.targets` (§4).
"""
