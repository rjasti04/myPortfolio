"""The backtest engine and validation protocol (intent §6-§7, Appendix B; R21-R40).

`simulator.py` runs a deployment (or several, netted - R40) day by day through
the same strategy code (`catalog/`) and the same limit, threshold and budget
functions (`alloc/`) as the live cycle (R27); `costs.py` is the fixed cost
table (§6); `fills.py` the fill conventions (R22); `panel.py` builds a
`catalog.context.Panel` from the lake; `result.py` is the simulator's output;
`metrics.py` the B2 diagnostics and significance statistics; `validation/` the
protocol (PBO, bootstrap, placebos, robustness, sensitivity, benchmarks,
gates and verdict); `research.py` the backtest, holdout and sensitivity jobs.
"""
