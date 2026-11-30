"""The validation protocol (intent §7, Appendix B; R28-R39).

Pure statistics, no I/O:

- `pbo.py` - probability of backtest overfitting by CSCV (R31);
- `bootstrap.py` - the seeded stationary block bootstrap and the T2/T3-only
  trade-order resampling (R32), reused by `monitor/kill.py`'s envelope (R41);
- `sensitivity.py` - B3's grid (one-at-a-time, heatmaps, 200 Latin-hypercube
  draws) and the plateau reading (R35);
- `gates.py` - the hard gates, the thresholds a pre-registration may only
  tighten, and the verdict (R36);
- `placebos.py` - random walk, block-shuffled returns, shuffled scores and
  1,000 random-signal portfolios (R33);
- `robustness.py` - execution lag, costs, delisting, fundamentals lag,
  ex-sector-neutral, leave-one-out and 80% subsamples (R34);
- `benchmarks.py` - the trend and factor benchmarks and the in-house
  four-factor (MKT, SMB, HML, UMD) regression inputs (R39);
- `walkforward.py` - consecutive out-of-sample windows (nothing is fitted, so
  no purged K-fold);
- `protocol.py` - runs all of it around one backtest, then the B3 grid, PBO,
  the final gates and the verdict; it fills every diagnostics section the
  gates read (`gates.GATE_KEYS`). The jobs that call it are in
  `engine/research.py`.
"""
