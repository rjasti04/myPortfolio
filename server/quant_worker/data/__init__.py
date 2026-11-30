"""Quant's data layer (§5, spec R9-R16): Sharadar ingest into a versioned
Parquet lake, snapshot validation, and the point-in-time helpers.

- `sharadar` - every vendor assumption (column names, codes, units), flagged;
- `fetch` - the Nasdaq Data Link bulk-export client (allowlisted egress);
- `lake` - versioned, content-addressed Parquet with per-partition checksums;
- `calendar` - sessions (price dates until PR 4 brings Alpaca's calendar);
- `pit` - `prices_asof`, `total_return_index`, `fundamentals_asof`,
  `universe_asof`, `etf_eligible`;
- `delisting` - the −30% / 0% / −50% stress rule;
- `cash` - the T-bill → BIL cash index;
- `factors` - in-house monthly MKT, SMB, HML;
- `snapshots` - validation, checksum, diff and the `data_snapshots` row;
- `instruments` - `quant.instruments`, refreshed from each passed snapshot;
- `ingest` - the CLI and the `ingest` job.
"""
