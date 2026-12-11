# Quant Deployment Playbook (Steps 1–10)

A field-by-field reference and starting-value playbook for every template
(`T1`, `T2`, `T3`, `F1`, `F2`, `F3`) across the 10-step deployment wizard in
`/quant.html`. See [`QUANT.md`](QUANT.md) for the mathematical specification of
each strategy and [`OPERATIONS.md`](OPERATIONS.md#set-up-the-quant-worker) for
worker and Alpaca paper-trading setup.

---

## Wizard Map & Account Prerequisites

### The 10 Wizard Steps (`frontend/js/quant/wizard.js`)

| Step | Wizard Label | What Happens | Notes |
| :---: | :--- | :--- | :--- |
| **1** | **Template** | Pick `T1`–`T3` (trend) or `F1`–`F3` (factor) | Local until Step 4; cannot change after creation |
| **2** | **Parameters** | Set deployment name, `offline_trials`, template params, and `X1`/`X2`/`Q1` rules | Every change from default counts as a trial |
| **3** | **Universe** | Choose a frozen preset or validate a custom ticker list | Prefer presets; custom lists set `hindsight_selected = true` |
| **4** | **Create** | Review summary and submit `POST /api/quant/deployments` | Creates the deployment in `draft` stage (`version = 1`) |
| **5** | **Budget and limits** | Set dollar limits and optional risk budget / cluster override | Raising a stored limit later requires step-up auth |
| **6** | **Risk thresholds** | Keep §10 defaults or customize stops, cooldowns, and ladders | Loosening a threshold later requires step-up auth |
| **7** | **Pre-registration** | Lock `hypothesis`, `metrics`, `max_drawdown_limit`, and optional gates | **Write-once** per version (enforced by DB trigger) |
| **8** | **Backtest** | Queue `single` backtest + automatic `sensitivity_grid` | Verdict stays `pending` until the grid job finishes |
| **9** | **Holdout** | Optional **one-time** test on the reserved last 756 sessions | Final per version; run only on your candidate to trade |
| **10** | **Shadow or activate** | Start in `shadow` (no broker) or `Activate on paper` (step-up auth) | First paper rebalance is always a forced dry run |

### Account-Wide Limits (Before Step 10)

Set global limits once on the **Limits** tab (`PUT /api/quant/limits`) to match
your Alpaca paper account balance. Example for a **\$100,000** Alpaca paper
account:

| Field | Suggested Value (`\$100k` account) | Bounds | Notes |
| :--- | :--- | :--- | :--- |
| `total_capital_cap` | `100000` | `> 0` | Sum of `allocated_capital` across `paper` + `paused` deployments cannot exceed this |
| `max_order_notional` | `50000` | `> 0` | Hard per-order cap across any paper deployment |
| `max_daily_notional` | `100000` | `> 0` | Hard daily gross traded cap across the account |
| `max_active_deployments` | `2` or `3` | `1`–`50` | Recommended starter pair (`T1` + `F1`) needs `>= 2` |
| `account_vol_target` | `0.10` | `(0, 0.25]` | Account-level annual volatility target used for cluster risk budgeting |

### Four Rules That Save Wasted Trials

1. **Start at published defaults (`v1`).** Every field changed from default—or
   optional rule toggled on—counts as a trial and deflates the Sharpe ratio
   (`DSR`). Change **one thing per new version** (`v2`, `v3`) so you know what
   helped.
2. **Fix the Step 7 `Metrics judged` pre-fill.** The wizard pre-fills
   `return_risk.max_drawdown`, which is not a B2 diagnostic key—replace it with
   `drawdown.max_dd`.
3. **Only fill `Published Sharpe` + `Published source` together** if you are
   citing an actual figure from a paper or book; otherwise leave both blank.
4. **Do not tune on Step 9 (Holdout).** You get one holdout run per version on
   the final ~3 years (756 sessions). Leave it unused until `v1` (or your final
   candidate) passes Step 8.

---

## Shared Reference for Steps 5–10

### Step 5: Budget and Limits

Every newly activated `paper` deployment starts at a **25% ramp** (e.g., \$25,000
effective exposure on a \$100,000 allocation) and rises +25 percentage points
per completed month whose tracking error vs. `shadow` stays within 2%.

| Field | Solo `\$100k` Deployment | `\$50k + \$50k` Pair (`T1` + `F1`) | Validation Rule |
| :--- | :--- | :--- | :--- |
| **Allocated capital (\$)** (`allocated_capital`) | `100000` | `50000` each | Sum across paper/paused ≤ `total_capital_cap` |
| **Max per order (\$)** (`max_order_notional`) | `30000` (T1–T3) / `15000` (F1–F3) | `15000` (T1–T3) / `10000` (F1–F3) | Must be ≤ `max_daily_notional` and ≤ global `max_order_notional` |
| **Max traded per day (\$)** (`max_daily_notional`) | `100000` | `50000` | Must be ≤ global `max_daily_notional` |
| **Max per position (\$)** (`max_position_notional`) | `30000` (T1, `position_cap=0.30`) / `50000` (T2–T3) / `10000` (F1–F3) | `15000` (T1) / `25000` (T2–T3) / `5000` (F1–F3) | Must be ≤ `allocated_capital` |
| **Risk budget (annual vol)** (`budget_vol`) | *(leave empty)* | *(leave empty)* | Optional `(0, 0.25]`; empty uses equal per-cluster budget |
| **Cluster override** (`cluster_override`) | *(leave empty)* | *(leave empty)* | Optional text ≤ 64 chars; empty uses worker clustering |

### Step 6: Risk Thresholds (§10 Defaults)

All templates share these defaults (`server/schemas/quant.py`). For trend
templates (`T1`–`T3`), leave position stops (`stop_loss_pct`,
`trailing_stop_kind`) **off**—exits are already built into the signal, and
extra stops diverge from the backtest.

| Field | Default | Bounds / Options | Suggestion |
| :--- | :--- | :--- | :--- |
| **Stop-loss** (`stop_loss_pct`) | Off (`null`) | `(0, 1)` fraction | Keep off for `T1`–`T3`; optional `0.15`–`0.20` only if pre-registered on `F1`–`F3` |
| **Trailing stop** (`trailing_stop_kind`) | `off` | `off`, `pct`, `atr` | Keep `off` for initial runs |
| **Trailing stop value** (`trailing_stop_value`) | *(disabled)* | `(0, 1)` for `pct`; `(0, 10]` for `atr` (× ATR20) | Only enabled if trailing stop ≠ `off` |
| **Re-entry cooldown (sessions)** (`reentry_cooldown_sessions`) | `5` | Integer `0`–`63` | Keep `5` |
| **Cooldown after a losing stop (sessions)** (`losing_stop_cooldown_sessions`) | `31` | Integer `0`–`63` | Keep `31` (tax-loss wash-sale buffer) |
| **Stops checked at** (`stop_check`) | `close` | `close`, `intraday` (every 2 min) | Keep `close` |
| **Daily loss limit** (`daily_loss_pct`) | `0.05` (on) | `(0, 1)` fraction of NAV | Keep `0.05` (pauses deployment on a 5% daily loss) |
| **Breakdown multiple** (`breakdown_multiple`) | `1.25` (on) | `1`–`5` | Keep `1.25` (pauses at 1.25× backtest max drawdown) |
| **Volatility breach multiple** (`vol_breach_multiple`) | `1.5` (on) | `1`–`5` | Keep `1.5` (scales exposure when 20-day vol > 1.5× budget) |
| **Drawdown ladder** (`drawdown_ladder`) | On (`true`) | Boolean | Keep on (100% exposure to −10% DD, linear down to 25% at −25% DD) |
| **Active breakdown** (`active_breakdown`) | On (`true`) | Boolean | Keep on |

### Step 7: Pre-Registration — B2 Metric Keys & Tightenable Gates

#### Valid B2 Metric Keys (`server/quant_worker/engine/metrics.py`)

Enter 1 to 40 keys, one per line:

- **Return & drawdown:** `return_risk.sharpe`, `return_risk.cagr`,
  `return_risk.vol`, `return_risk.sortino`, `return_risk.calmar`,
  `drawdown.max_dd`, `drawdown.avg_dd`, `drawdown.longest_underwater_sessions`,
  `drawdown.ulcer`, `drawdown.cdar95`
- **Benchmarks & factors:** `benchmark.equity.beta`,
  `benchmark.equity.correlation`, `benchmark.equity.up_capture`,
  `benchmark.equity.down_capture`, `benchmark.sixty_forty.correlation`,
  `benchmark.factor.alpha`, `benchmark.factor.alpha_t`
- **Signal & implementation:** `signal.ic_mean`, `signal.ic_ir`,
  `signal.ic_t_nw`, `signal.worst_equity_months_return`,
  `implementation.turnover_annual_one_way`, `implementation.cost_drag_bp`,
  `implementation.break_even_cost_multiple`, `implementation.holding_period`
- **Statistical & tail:** `significance.dsr`, `significance.psr_zero`,
  `significance.psr_haircut`, `bootstrap.sharpe_p5`, `bootstrap.max_dd_p95`,
  `tail.cvar95_monthly`, `tail.worst_month`

#### Optional Gates (`server/quant_worker/catalog/preregistration.py`)

Under **Tighten gates (optional)**, leave defaults as-is unless tightening
(`min` gates can only go up; `max` gates can only go down):

| Gate Key | Default | Direction | Meaning |
| :--- | ---: | :--- | :--- |
| `dsr_min` | `0.95` | `min` | Deflated Sharpe Ratio |
| `pbo_max` | `0.20` | `max` | Probability of Backtest Overfitting (unvalidated threshold) |
| `pbo_reject_above` | `0.5` | `max` | PBO above this forces `rejected` regardless of other gates |
| `bootstrap_sharpe_lower_min` | `0.0` | `min` | 5th-percentile block-bootstrap Sharpe |
| `break_even_multiple_min` | `3.0` | `min` | Break-even transaction-cost multiple |
| `lag2_ratio_min` | `0.70` | `min` | Sharpe(lag 2) / Sharpe(lag 1) |
| `sharpe_at_2x_costs_min` | `0.0` | `min` | Sharpe at 2× assumed transaction costs |
| `leave_one_out_min_sharpe` | `0.0` | `min` | Trend: worst ticker-drop Sharpe |
| `subsample_positive_share_min` | `0.90` | `min` | Factor: share of 80% subsamples with positive Sharpe |
| `walkforward_positive_share_min` | `0.60` | `min` | Share of 12-month walk-forward windows > 0 |
| `factor_alpha_t_min` | `2.0` | `min` | Factor: Newey-West factor alpha t-stat |
| `ic_t_min` | `2.0` | `min` | Factor: Newey-West signal IC t-stat |
| `placebo_percentile_min` | `0.95` | `min` | Minimum percentile vs. random/shuffled placebos |
| `plateau_r10_min` | `0.7` | `min` | Sensitivity Sharpe ratio vs. base at ±10% |
| `plateau_r20_min` | `0.5` | `min` | Sensitivity Sharpe ratio vs. base at ±20% |
| `plateau_max_step` | `0.3` | `max` | Max adjacent sensitivity step drop |
| `heatmap_cell_r_min` | `0.5` | `min` | Minimum ratio per 2D heatmap cell |
| `heatmap_share_min` | `0.6` | `min` | Share of valid heatmap cells meeting `heatmap_cell_r_min` |
| `joint_positive_share_min` | `0.9` | `min` | Share of 200 joint parameter draws with Sharpe > 0 |
| `joint_median_r_min` | `0.7` | `min` | Median Sharpe ratio across the 200 joint draws |
| `es99_sigma_multiple_max` | `3.0` | `max` | Max 99% monthly expected shortfall / monthly σ |

### Steps 8–10: Backtest, Holdout, and Launch

- **Step 8 (`Backtest`):** Click **Run backtest** (`single` mode). Expect two
  jobs in `quant.jobs`: `backtest` followed automatically by `sensitivity_grid`.
  Wait for `verdict` (`validated` = 0 failed gates; `unvalidated` = 1 failed gate;
  `rejected` = ≥ 2 failed gates or `pbo > 0.5`).
- **Step 9 (`Holdout`):** Skip while iterating. Click **Run the one-time
  holdout** only on the version you intend to trade.
- **Step 10 (`Shadow or activate`):**
  - **Start in shadow:** Runs daily against live market closes without touching
    Alpaca; requires Step 7 pre-registration + Step 8 succeeded backtest.
  - **Activate on paper (step-up auth):** Requires `QUANT_PAPER_TRADING_ENABLED=true`
    on both API and worker, kill switch released, finished verdict, deployment +
    global limits set, available capital, and slot under `max_active_deployments`.
    First rebalance after activation is always a forced dry run (`cycle_dry_run`).

---

## Template 1: `T1 · trend_ensemble`

**Profile:** Trend family · Daily rebalance · 512-session warm-up · Universe
`list` (1–50 tickers) · Refuses cash-like ETFs (`BIL`, `SGOV`) · `short` mode is
backtest-and-paper capable (`short_mode = "short"`), default `flat` (long-only).

### Step 1 (`Template`)
Select **`T1 · Trend ensemble`**.

### Step 2 (`Parameters`)

- **Deployment name:** `Trend - multi-asset v1` (unique, 1–80 chars)
- **Offline trials:** `0`

| Parameter | Default | Bounds / Options | Meaning | Suggested (`v1`) |
| :--- | :--- | :--- | :--- | :--- |
| `ewmac_multiplier` | `1.0` | `0.5`–`1.5` | Scales EWMAC `(16,64)`, `(32,128)`, `(64,256)` | `1.0` |
| `breakout_multiplier` | `1.0` | `0.5`–`1.5` | Scales breakout windows `40/80/160` | `1.0` |
| `tsmom_multiplier` | `1.0` | `0.5`–`1.5` | Scales excess-return momentum `63/126/252` | `1.0` |
| `vol_span` | `35` | `10`–`100` (int) | EWMA volatility span (sessions) | `35` |
| `vol_blend` | `0.7` | `0.0`–`1.0` | Blend weight on fast vs. expanding vol | `0.7` |
| `vol_floor` | `0.04` | `0.01`–`0.20` | Annualized volatility floor | `0.04` |
| `vol_target` | `0.10` | `(0, 0.25]` | Portfolio annualized vol target (`σ_tgt`) | `0.10` |
| `forecast_cap` | `20.0` | `(0, 40.0]` | Max `|forecast|` after FDM scaling | `20.0` |
| `fdm_cap` | `2.5` | `1.0`–`5.0` | Max forecast diversification multiplier | `2.5` |
| `idm_cap` | `2.5` | `1.0`–`5.0` | Max instrument diversification multiplier | `2.5` |
| `idm_window_weeks` | `104` | `26`–`260` (int) | Expanding/rolling correlation window for IDM | `104` |
| `position_cap` | `0.30` | `(0, 1.0]` | Max single-instrument weight (`x_cap`) | `0.30` |
| `gross_cap` | `1.0` | `(0, 1.0]` | Max total gross portfolio weight | `1.0` |
| `buffer` | `0.10` | `0.0`–`0.5` | No-trade buffer width (`0.10` = 10% of target) | `0.10` |
| `scalar_mode` | `estimated` | `estimated`, `fixed` | Expanding data-driven scalars vs. fixed literature scalars | `estimated` |
| `short_mode` | `flat` | `flat`, `short` | Long-only (`flat`) vs. long/short (`short`) | `flat` |
| `dead_zone` | `5.0` | `0.0`–`20.0` | Forecast threshold used only if `q1_dead_zone` is on | `5.0` |

**Optional rules (all `false` in `v1`):**
- `X1` `x1_vol_brake`: scales exposure by `σ_tgt / σ20` when 20-day vol > 1.5× `σ_tgt`
- `X2` `x2_fast_veto`: caps longs at 50% when EWMAC(16,64) and BO(40) are both ≤ 0
- `Q1` `q1_dead_zone`: skips new entries/increases unless `|F| >= dead_zone`

### Step 3 (`Universe`)
Choose preset **`Multi-asset 20` (`multi_asset_20`)** — 20 liquid ETFs across
equity (`SPY IWM EFA EEM EWJ`), real estate (`VNQ RWX`), bonds (`TLT IEF SHY LQD HYG TIP EMB BWX`),
commodities (`GLD SLV DBC USO`), and currency (`UUP`). *(Alternative: `sector_spdrs_11`.)*

### Step 4 (`Create`)
Confirm `Changed parameters: None: the published defaults` and click **Create deployment**.

### Step 5 (`Budget and limits`)
- **Solo \$100k:** `allocated_capital = 100000`, `max_order_notional = 30000`, `max_daily_notional = 100000`, `max_position_notional = 30000` (matches `position_cap = 0.30`).
- **Paired \$50k (with `F1`):** `allocated_capital = 50000`, `max_order_notional = 15000`, `max_daily_notional = 50000`, `max_position_notional = 15000`.

### Step 6 (`Risk thresholds`)
Keep all §10 defaults (`stop_loss_pct` off, `trailing_stop_kind = off`, `daily_loss_pct = 0.05`, `breakdown_multiple = 1.25`, `vol_breach_multiple = 1.5`, `drawdown_ladder = true`, `active_breakdown = true`).

### Step 7 (`Pre-registration`)
- **Hypothesis:**
  ```text
  Multi-asset trend following across 20 liquid ETFs at a 10% vol target earns a positive Sharpe after costs with low equity correlation and smaller drawdowns than SPY, concentrated during sustained macro trends and equity bear markets.
  ```
- **Metrics judged:**
  ```text
  return_risk.sharpe
  return_risk.cagr
  drawdown.max_dd
  benchmark.equity.correlation
  benchmark.equity.down_capture
  implementation.turnover_annual_one_way
  ```
- **Max drawdown limit:** `0.25`
- **Published Sharpe / source:** leave blank (or cite your own verified reference).
- **Tighten gates:** leave at defaults.

### Steps 8–10 (`Backtest`, `Holdout`, `Shadow or activate`)
- Run `single` backtest; expect moderate Sharpe (~0.4–0.7), low equity
  correlation, and sensitivity plateau stability across multipliers.
- **v2 ideas (only after `v1`):** test `X1` (`x1_vol_brake = true`) as `v2`, or
  `short_mode = "short"` as its own version (`v3`).

---

## Template 2: `T2 · sma_timing`

**Profile:** Trend family · Monthly rebalance · 252-session warm-up · Universe
`list` (2–30 tickers) · Refuses cash-like ETFs. Claim is lower drawdown and
volatility rather than beating buy-and-hold in every bull market.

### Step 1 (`Template`)
Select **`T2 · SMA timing`**.

### Step 2 (`Parameters`)

- **Deployment name:** `SMA timing - multi-asset v1` (or `SMA timing - sectors v1`)
- **Offline trials:** `0`

| Parameter | Default | Bounds / Options | Meaning | Suggested (`v1`) |
| :--- | :--- | :--- | :--- | :--- |
| `sma_months` | `10` | `3`–`24` (int) | Month-end simple moving average lookback | `10` |
| `weighting` | `equal` | `equal`, `invvol` | Weighting across active risk assets | `equal` |
| `vol_span` | `35` | `10`–`100` (int) | EWMA vol span (used when `weighting = "invvol"`) | `35` |
| `vol_blend` | `0.7` | `0.0`–`1.0` | Fast/expanding vol blend | `0.7` |
| `vol_floor` | `0.04` | `0.01`–`0.20` | Annualized vol floor | `0.04` |
| `atr_multiple` | `3.0` | `(0, 10.0]` | ATR multiple used only if `x2_atr_stop` is on | `3.0` |
| `atr_window` | `20` | `5`–`100` (int) | ATR window (sessions) used if `x2_atr_stop` is on | `20` |
| `band` | `0.02` | `0.0`–`0.10` | Hysteresis band (±2%) used only if `q1_band` is on | `0.02` |

**Optional rules (all `false` in `v1`):**
- `X1` `x1_weekly_exit`: checks SMA exits weekly while keeping entries monthly
- `X2` `x2_atr_stop`: exits if close drops `atr_multiple × ATR(atr_window)` below high
- `Q1` `q1_band`: requires price above `SMA × (1 + band)` to enter and below `SMA × (1 - band)` to exit

### Step 3 (`Universe`)
Choose **`Multi-asset 20` (`multi_asset_20`)** or **`Sector SPDRs 11` (`sector_spdrs_11`)**.

### Step 4 (`Create`)
Confirm `None: the published defaults` and click **Create deployment**.

### Step 5 (`Budget and limits`)
- **Solo \$100k:** `allocated_capital = 100000`, `max_order_notional = 50000`, `max_daily_notional = 100000`, `max_position_notional = 25000` (`multi_asset_20` / `sector_spdrs_11` equal-weights are 5%–9% per ticker, so \$25k gives ample headroom).

### Step 6 (`Risk thresholds`)
Keep all §10 defaults (`stop_loss_pct` off, `trailing_stop_kind = off`).

### Step 7 (`Pre-registration`)
- **Hypothesis:**
  ```text
  Holding each asset only when month-end close exceeds its 10-month SMA avoids prolonged high-volatility bear-market regimes, reducing max drawdown and improving Sharpe relative to an always-invested equal-weight portfolio.
  ```
- **Metrics judged:**
  ```text
  return_risk.sharpe
  return_risk.calmar
  drawdown.max_dd
  benchmark.equity.down_capture
  implementation.turnover_annual_one_way
  ```
- **Max drawdown limit:** `0.20` (for `multi_asset_20`) or `0.25` (for `sector_spdrs_11`)

### Steps 8–10 (`Backtest`, `Holdout`, `Shadow or activate`)
- Run `single` backtest, wait for sensitivity grid, then test in `shadow` or `paper`.
- **v2 idea:** test `Q1` (`q1_band = true`, keeping `band = 0.02`) or `weighting = "invvol"` in separate versions to see whether whipsaw/volatility weighting improves net Sharpe after costs.

---

## Template 3: `T3 · momentum_rotation`

**Profile:** Trend family · Monthly rebalance (`1`/`2`/`4` tranches) ·
252-session warm-up · Universe `list` (4–30 tickers) · Refuses cash-like ETFs ·
Constraint: `top_k <= floor(N / 2)` (e.g., max `top_k = 5` on `sector_spdrs_11`).

### Step 1 (`Template`)
Select **`T3 · Momentum rotation`**.

### Step 2 (`Parameters`)

- **Deployment name:** `Momentum rotation - sectors v1`
- **Offline trials:** `0`

| Parameter | Default | Bounds / Options | Meaning | Suggested (`v1`) |
| :--- | :--- | :--- | :--- | :--- |
| `top_k` | `3` | `1`–`15` (int, `≤ floor(N/2)`) | Number of top-ranked assets held (cash if below cash return) | `3` |
| `window_multiplier` | `1.0` | `0.5`–`1.5` | Scales `63/126/252`-session blend momentum | `1.0` |
| `hold_buffer` | `1` | `0`–`5` (int) | Keep existing holding while rank ≤ `top_k + hold_buffer` | `1` |
| `weighting` | `equal` | `equal`, `invvol` | Weight across the `top_k` slots | `equal` |
| `tranches` | `1` | `1`, `2`, `4` | Staggered monthly/semi-monthly/weekly rebalance tranches | `1` |
| `vol_span` | `35` | `10`–`100` (int) | EWMA vol span (for `invvol` weighting / crash exit) | `35` |
| `vol_blend` | `0.7` | `0.0`–`1.0` | Fast/expanding vol blend | `0.7` |
| `vol_floor` | `0.04` | `0.01`–`0.20` | Annualized vol floor | `0.04` |

**Optional rules (all `false` in `v1`):**
- `X1` `x1_slot_crash`: exits a slot to cash if return since rebalance `< -2 × σ* × sqrt(n/252)`
- `X2` `x2_weekly_filter`: moves a holding to cash at week-end if 63-day return trails cash
- `Q1` `q1_consistency`: requires every lookback window (`63`, `126`, `252` scaled) to beat cash

### Step 3 (`Universe`)
Choose **`Sector SPDRs 11` (`sector_spdrs_11`)** (or `multi_asset_20`).

### Step 4 (`Create`)
Confirm `None: the published defaults` and click **Create deployment**.

### Step 5 (`Budget and limits`)
- **Solo \$100k:** `allocated_capital = 100000`, `max_order_notional = 40000`, `max_daily_notional = 100000`, `max_position_notional = 40000` (each of `top_k = 3` equal-weight slots is 33.3% = \$33,333, so `max_position_notional` needs ≥ \$34k on a \$100k book).

### Step 6 (`Risk thresholds`)
Keep all §10 defaults (`stop_loss_pct` off, `trailing_stop_kind = off`).

### Step 7 (`Pre-registration`)
- **Hypothesis:**
  ```text
  Rotating monthly into the top 3 US equity sectors ranked by multi-horizon momentum that also beat T-bill cash captures persistent cross-sector leadership while moving uninvested slots to cash during broad selloffs.
  ```
- **Metrics judged:**
  ```text
  return_risk.sharpe
  return_risk.cagr
  drawdown.max_dd
  benchmark.equity.down_capture
  implementation.turnover_annual_one_way
  ```
- **Max drawdown limit:** `0.25`

### Steps 8–10 (`Backtest`, `Holdout`, `Shadow or activate`)
- Run `single` backtest; watch `implementation.turnover_annual_one_way` and
  `leave_one_out_min_sharpe` (since `top_k = 3` is concentrated).
- **v2 idea:** test `tranches = 4` (with `weighting = "invvol"` in `v3`) to reduce
  monthly rebalance timing luck.

---

## Template 4: `F1 · multi_factor`

**Profile:** Factor family · Monthly rebalance (`1`–`4` tranches, default `4`) ·
252-session warm-up · Universe `rule` or `list` (≥ 50 tickers) · `long_short`
option is backtest-only (`false` by default).

### Step 1 (`Template`)
Select **`F1 · Multi-factor`**.

### Step 2 (`Parameters`)

- **Deployment name:** `Multi-factor - US stocks v1`
- **Offline trials:** `0`

| Parameter | Default | Bounds / Options | Meaning | Suggested (`v1`) |
| :--- | :--- | :--- | :--- | :--- |
| `universe_top_n` | `1000` | `50`–`3000` (int) | Top N US common stocks by market cap | `1000` |
| `price_min` | `5.0` | `>= 0` | Minimum unadjusted share price (\$) | `5.0` |
| `adv_min` | `5000000` (`5e6`) | `>= 0` | Min 63-day median daily dollar volume (\$) | `5000000` |
| `fundamentals_lag` | `3` | `0`–`30` (int) | Sessions after `datekey` before SF1 filing is usable | `3` |
| `stale_months` | `15` | `3`–`36` (int) | Max age of latest fundamental report | `15` |
| `vol_span` | `35` | `10`–`100` (int) | EWMA volatility span | `35` |
| `vol_blend` | `0.7` | `0.0`–`1.0` | Fast/expanding vol blend | `0.7` |
| `vol_floor` | `0.04` | `0.01`–`0.20` | Annualized vol floor | `0.04` |
| `rank_buffer_ratio` | `1.1` | `1.0`–`2.0` | Existing holdings stay eligible up to rank `1.1 × N` | `1.1` |
| `enter` | `0.20` | `(0, 1.0]` | Top-score percentile threshold to enter (`<= exit`) | `0.20` |
| `exit` | `0.30` | `(0, 1.0]` | Percentile threshold to exit (`>= enter`) | `0.30` |
| `cap_floor` | `0.02` | `(0, 1.0]` | Single-stock weight cap floor | `0.02` |
| `cap_multiple` | `1.5` | `(0, 10.0]` | Single-stock cap `max(cap_floor, cap_multiple / n_hold)` | `1.5` |
| `sector_slack` | `0.05` | `0.0`–`1.0` | Allowed sector weight deviation vs. universe | `0.05` |
| `tranches` | `4` | `1`–`4` (int) | Number of staggered monthly rebalance tranches | `4` |
| `momentum_lookback` | `252` | `100`–`400` (int) | Lookback sessions for price momentum | `252` |
| `momentum_skip` | `21` | `0`–`63` (int) | Recent sessions skipped (reversal avoidance) | `21` |
| `lowvol_window` | `252` | `100`–`400` (int) | Volatility lookback window (sessions) | `252` |
| `weight_value` | `1.0` | `0.0`–`5.0` | Value factor weight (sum of 4 weights must be `> 0`) | `1.0` |
| `weight_momentum` | `1.0` | `0.0`–`5.0` | Momentum factor weight | `1.0` |
| `weight_quality` | `1.0` | `0.0`–`5.0` | Quality factor weight | `1.0` |
| `weight_lowvol` | `1.0` | `0.0`–`5.0` | Low-volatility factor weight | `1.0` |
| `sector_neutral` | `true` | Boolean | Score/select within sectors vs. whole universe | `true` |
| `long_short` | `false` | Boolean | Backtest-only long/short mode | `false` |

**Optional rules (all `false` in `v1`):**
- `X1` `x1_idio_crash`: exits a stock whose 21-day sector-relative return `< -3·σ_idio·sqrt(21/252)`
- `X2` `x2_vol_managed`: scales exposure by `min(1, σ_ref / σ21)`
- `Q1` `q1_deal_pinned`: excludes likely M&A-pinned stocks (`21d vol < 0.3×252d vol` and `|21d ret| < 2%`)

### Step 3 (`Universe`)
Choose **`US common stocks (rule)` (`us_stocks_rule`)**.

### Step 4 (`Create`)
Confirm `None: the published defaults` and click **Create deployment**.

### Step 5 (`Budget and limits`)
- **Solo \$100k:** `allocated_capital = 100000`, `max_order_notional = 15000`, `max_daily_notional = 100000`, `max_position_notional = 10000` (200-stock portfolio averages 0.5% = \$500/name; `cap_floor = 0.02` caps any single name at \$2,000 on a \$100k book).
- **Paired \$50k (with `T1`):** `allocated_capital = 50000`, `max_order_notional = 10000`, `max_daily_notional = 50000`, `max_position_notional = 5000`.

### Step 6 (`Risk thresholds`)
Keep all §10 defaults.

### Step 7 (`Pre-registration`)
- **Hypothesis:**
  ```text
  A four-tranche, sector-neutral top-quintile portfolio of large/mid-cap US equities combining value, momentum, quality, and low volatility earns positive Fama-French factor alpha and higher risk-adjusted return than SPY after realistic transaction costs.
  ```
- **Metrics judged:**
  ```text
  return_risk.sharpe
  return_risk.cagr
  drawdown.max_dd
  benchmark.factor.alpha
  benchmark.factor.alpha_t
  signal.ic_t_nw
  implementation.turnover_annual_one_way
  ```
- **Max drawdown limit:** `0.30` (long-only US equities will still see broad equity drawdowns)

### Steps 8–10 (`Backtest`, `Holdout`, `Shadow or activate`)
- Run `single` backtest; check `factor_alpha_t_min` (`>= 2.0`), `ic_t_min` (`>= 2.0`), and `subsample_positive_share_min` (`>= 0.90`).
- **v2 idea:** test `sector_neutral = false` or `X2` (`x2_vol_managed = true`) in a separate version.

---

## Template 5: `F2 · conservative_formula`

**Profile:** Factor family · Quarterly rebalance (`1` or `3` tranches) ·
630-session warm-up · Universe **`rule` only** (custom ticker lists are
disabled). Selects the top `n_hold` stocks by net payout yield + momentum from
the low-volatility half (`keep_lowvol`) of the stock universe.

### Step 1 (`Template`)
Select **`F2 · Conservative formula`**.

### Step 2 (`Parameters`)

- **Deployment name:** `Conservative formula - US stocks v1`
- **Offline trials:** `0`

| Parameter | Default | Bounds / Options | Meaning | Suggested (`v1`) |
| :--- | :--- | :--- | :--- | :--- |
| `universe_top_n` | `1000` | `50`–`3000` (int) | Top N US common stocks by market cap | `1000` |
| `price_min` | `5.0` | `>= 0` | Minimum unadjusted share price (\$) | `5.0` |
| `adv_min` | `5000000` (`5e6`) | `>= 0` | Min 63-day median daily dollar volume (\$) | `5000000` |
| `fundamentals_lag` | `3` | `0`–`30` (int) | Sessions after `datekey` before SF1 filing is usable | `3` |
| `stale_months` | `15` | `3`–`36` (int) | Max age of latest fundamental report | `15` |
| `vol_span` | `35` | `10`–`100` (int) | EWMA volatility span | `35` |
| `vol_blend` | `0.7` | `0.0`–`1.0` | Fast/expanding vol blend | `0.7` |
| `vol_floor` | `0.04` | `0.01`–`0.20` | Annualized vol floor | `0.04` |
| `keep_lowvol` | `0.5` | `(0, 1.0]` | Fraction of lowest-volatility stocks retained before ranking | `0.5` |
| `n_hold` | `100` | `10`–`500` (int) | Number of stocks held (`1/n_hold` equal weight) | `100` |
| `vol_months` | `36` | `12`–`60` (int) | Trailing return-volatility window (months) | `36` |
| `momentum_months` | `12` | `3`–`24` (int) | Momentum lookback (`ME(m-1) / ME(m-momentum_months)`) | `12` |
| `tranches` | `1` | `1`, `3` | Rebalance once per quarter (`1`) or monthly overlapping (`3`) | `1` |
| `sector_cap` | `none` | `none`, `capweight_plus` | Unconstrained vs. universe cap-weight + `sector_slack` | `none` |
| `sector_slack` | `0.10` | `0.0`–`1.0` | Slack added to cap-weight when `sector_cap = "capweight_plus"` | `0.10` |

**Optional rules (all `false` in `v1`):**
- `X1` `x1_idio_crash`: same idiosyncratic crash exit as F1 X1
- `X2` `x2_sector_drawdown`: trims a sector trailing the universe by > 15% over 63 sessions down to universe weight
- `Q1` `q1_payout_coverage`: excludes firms where TTM payouts > 1.5× TTM FCF or FCF ≤ 0 with positive payout

### Step 3 (`Universe`)
Choose **`US common stocks (rule)` (`us_stocks_rule`)** *(only option)*.

### Step 4 (`Create`)
Confirm `None: the published defaults` and click **Create deployment**.

### Step 5 (`Budget and limits`)
- **Solo \$100k:** `allocated_capital = 100000`, `max_order_notional = 15000`, `max_daily_notional = 100000`, `max_position_notional = 10000` (`n_hold = 100` is 1% = \$1,000/stock on a \$100k book).

### Step 6 (`Risk thresholds`)
Keep all §10 defaults.

### Step 7 (`Pre-registration`)
- **Hypothesis:**
  ```text
  Selecting 100 low-volatility US stocks with the highest combined net payout yield and 12-month momentum compounds with lower volatility and milder drawdowns than the broad equity market while avoiding speculative growth bubbles.
  ```
- **Metrics judged:**
  ```text
  return_risk.sharpe
  return_risk.vol
  drawdown.max_dd
  benchmark.equity.down_capture
  benchmark.factor.alpha
  implementation.turnover_annual_one_way
  ```
- **Max drawdown limit:** `0.25`

### Steps 8–10 (`Backtest`, `Holdout`, `Shadow or activate`)
- Run `single` backtest; note that a 100-stock low-vol book carries higher tracking error vs. the S&P 500 during mega-cap growth rallies.
- **v2 idea:** test `sector_cap = "capweight_plus"` (or `Q1` `q1_payout_coverage = true`) in a separate version.

---

## Template 6: `F3 · residual_momentum`

**Profile:** Factor family · Monthly rebalance · 630-session warm-up (needs
36-month Fama-French factor regression) · Universe `rule` or `list` (≥ 50
tickers) · Cross-field constraints: `min_regression_obs <= regression_months`
and `min_ranking_obs <= ranking_months`.

### Step 1 (`Template`)
Select **`F3 · Residual momentum`**.

### Step 2 (`Parameters`)

- **Deployment name:** `Residual momentum - US stocks v1`
- **Offline trials:** `0`

| Parameter | Default | Bounds / Options | Meaning | Suggested (`v1`) |
| :--- | :--- | :--- | :--- | :--- |
| `universe_top_n` | `1000` | `50`–`3000` (int) | Top N US common stocks by market cap | `1000` |
| `price_min` | `5.0` | `>= 0` | Minimum unadjusted share price (\$) | `5.0` |
| `adv_min` | `5000000` (`5e6`) | `>= 0` | Min 63-day median daily dollar volume (\$) | `5000000` |
| `fundamentals_lag` | `3` | `0`–`30` (int) | Sessions after `datekey` before SF1 filing is usable | `3` |
| `stale_months` | `15` | `3`–`36` (int) | Max age of latest fundamental report | `15` |
| `vol_span` | `35` | `10`–`100` (int) | EWMA volatility span | `35` |
| `vol_blend` | `0.7` | `0.0`–`1.0` | Fast/expanding vol blend | `0.7` |
| `vol_floor` | `0.04` | `0.01`–`0.20` | Annualized vol floor | `0.04` |
| `rank_buffer_ratio` | `1.1` | `1.0`–`2.0` | Existing holdings stay eligible up to rank `1.1 × N` | `1.1` |
| `enter` | `0.20` | `(0, 1.0]` | Top-score percentile threshold to enter (`<= exit`) | `0.20` |
| `exit` | `0.30` | `(0, 1.0]` | Percentile threshold to exit (`>= enter`) | `0.30` |
| `cap_floor` | `0.02` | `(0, 1.0]` | Single-stock weight cap floor | `0.02` |
| `cap_multiple` | `1.5` | `(0, 10.0]` | Single-stock cap `max(cap_floor, cap_multiple / n_hold)` | `1.5` |
| `sector_slack` | `0.05` | `0.0`–`1.0` | Allowed sector weight deviation vs. universe | `0.05` |
| `regression_months` | `36` | `12`–`60` (int) | Trailing Fama-French 3-factor regression window (months) | `36` |
| `min_regression_obs` | `30` | `6`–`60` (int, `≤ regression_months`) | Minimum non-missing months for regression | `30` |
| `ranking_months` | `11` | `3`–`24` (int) | Residual return ranking window (`m-12` to `m-2`) | `11` |
| `min_ranking_obs` | `9` | `2`–`24` (int, `≤ ranking_months`) | Minimum residual months required to rank | `9` |

**Optional rules (all `false` in `v1`):**
- `X1` `x1_vol_scaling`: scales exposure by `min(1, 0.12 / σ_126)` on deployment returns
- `X2` `x2_panic_brake`: caps exposure at 50% when universe 24m return < 0 and 21d vol > 10y 90th pct
- `Q1` `q1_info_continuity`: requires ≥ 7 of the 11 residual months to share the score's sign

### Step 3 (`Universe`)
Choose **`US common stocks (rule)` (`us_stocks_rule`)**.

### Step 4 (`Create`)
Confirm `None: the published defaults` and click **Create deployment**.

### Step 5 (`Budget and limits`)
- **Solo \$100k:** `allocated_capital = 100000`, `max_order_notional = 15000`, `max_daily_notional = 100000`, `max_position_notional = 10000`.

### Step 6 (`Risk thresholds`)
Keep all §10 defaults.

### Step 7 (`Pre-registration`)
- **Hypothesis:**
  ```text
  Ranking US stocks by standardized residual returns after regressing out Fama-French market, size, and value exposures captures firm-specific underreaction while cutting momentum-crash drawdowns at market turning points.
  ```
- **Metrics judged:**
  ```text
  return_risk.sharpe
  return_risk.cagr
  drawdown.max_dd
  benchmark.factor.alpha
  benchmark.factor.alpha_t
  signal.ic_t_nw
  implementation.turnover_annual_one_way
  ```
- **Max drawdown limit:** `0.30`

### Steps 8–10 (`Backtest`, `Holdout`, `Shadow or activate`)
- Run `single` backtest; compare `drawdown.max_dd` and `benchmark.factor.alpha`
  against raw momentum (`F1` with `weight_momentum = 1` or `T3`).
- **v2 idea:** test `X2` (`x2_panic_brake = true`) or `Q1` (`q1_info_continuity = true`)
  in separate versions.
