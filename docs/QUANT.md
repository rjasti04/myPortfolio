# Quant Strategies

How Quant's six strategy templates turn market data into target weights, with
worked examples, and how to configure, validate and run them. Quant is the
admin's research and paper-trading desk ([ADR-035](ADR.md)). This guide is
for the owner using it. A superuser the admin grants **Quant** gets research
access to the same, single workspace ([ADR-037](ADR.md)): every read, and
building, editing, pre-registering, backtesting and shadowing deployments,
including the single-use holdout run, each audited under their own id. The
trading controls stay the admin's: step-up, activate, pause, stop, resuming a
paused deployment, every limit, risk threshold and budget, the kill switch and
acknowledging an alert. For a research-access account the page shows a
"Research access" notice and draws none of those controls; in the New wizard
the launch step offers shadow only, with no budget, limits or risk controls. The code reference is
[`BACKEND.md`](BACKEND.md#quant_worker), the HTTP contract is
[`API.md`](API.md#quant-), and the operator runbook is
[`OPERATIONS.md`](OPERATIONS.md#run-quant-paper-trading).

**Standalone Quant frontend ([ADR-038](ADR.md)).** Quant ships as an
independent React 19 + TypeScript + Vite 6 application in top-level `quant/`
(served at `/quant/` via `dist/quant/`). Legacy `frontend/quant.*` has been
retired and `frontend/sw.js` bypasses `/quant`, `/quant/*`, and `/quant.html`.
See [`QUANT_FRONTEND.md`](QUANT_FRONTEND.md) and
[`QUANT_DESIGN.md`](QUANT_DESIGN.md).

The code is the source of truth. Each template's rules are in its module's
docstring under `server/quant_worker/catalog/`, its parameters and bounds in
`catalog/params.py`, and its metadata in `catalog/registry.py`. The
normative pseudocode is Appendix A of `.claude/intents/2026-11-28-quant.md`.

## The model in one paragraph

You never upload code. You pick one of six reviewed **templates**, give it
**parameters** (or keep the published defaults) and a **universe** (a frozen
preset or your own ticker list), and that makes a **deployment**. Each
distinct configuration is a **version**, identified by a `config_hash`. Before
a version can be backtested it needs a **pre-registration**: what you expect,
what you will judge it on, and the drawdown you will not accept. The worker
backtests it on point-in-time data, runs the validation protocol and the
±20% sensitivity grid, and gives a **verdict**. A version with a ready run
can go to **shadow** (a simulated book re-run daily) and then to **paper**
(real orders on Alpaca's paper account only). Live trading does not exist.

```text
draft ──PUT preregistration──▶ backtest (single) ──▶ sensitivity grid ──▶ verdict
                                       │
                walk_forward · combined · holdout (once)
                                       ▼
                       shadow ──activate (step-up)──▶ paper ──▶ pause / stop
```

## Concepts every template shares

**Timing.** A signal is computed from the close of session *t*, once that
session's data snapshot has passed validation. A rebalance is a day order sent
15 minutes before the close of *t + 1* (12:45 ET on half-days), and a backtest
fills it at that close. Protective exits go at the open + 10 minutes, and a
backtest charges them three times the normal half-spread.

**Prices.** Every return and signal uses the split- and dividend-adjusted
close `P`. The unadjusted close is used only for the $5 price floor. The cash
index `C` is BIL, the 1-3 month T-bill ETF. Idle money and every "safe asset"
slot sit in it.

**Volatility, σ\*.** Every template sizes or ranks with the same estimate:

```text
r[t]   = ln(P[t] / P[t−1])
σf[t]  = √252 · √EMA_35(r²)                                # fast EWMA vol, annualised
σ*[t]  = max(0.7·σf + 0.3·mean(σf over ≤ 2,520 sessions), 0.04)   # needs ≥ 252 sessions
```

The 70/30 blend pulls a spike back toward the long-run level, and the 4% floor
stops a near-flat instrument from receiving a huge position. `vol_span`,
`vol_blend` and `vol_floor` expose the three constants on every template.

**Data guards.** Each symbol has a status at every signal:

| Status | When | Effect |
| :--- | :--- | :--- |
| `OK` | A bar dated *t* exists and is tradable | Normal |
| `STALE` | No bar dated *t* | Signal frozen at *t − 1*; no buys; sells allowed |
| `HALTED` | Zero volume, or Alpaca marks it not tradable or inactive | As `STALE` |
| `DELISTED` | The vendor's delisting date is on or before *t* | Closed at the last price × (1 + delisting return) |

A symbol that is not `OK` for more than five sessions in a row is targeted to
0 the next time it can trade.

**Ties.** Every ranking breaks ties the same way: score descending, then lower
σ\*, then higher 63-day median dollar volume, then ticker ascending. Two runs
on the same data always pick the same names.

**Orders.** A deployment's target weight becomes
`delta$ = target_w · NAV − held$`. A delta under the larger of $25 and the
template's buffer is skipped. Risk exits go first, then sells, then buys.
Orders from every running deployment are netted per symbol before anything
reaches the broker, so two deployments trading in opposite directions cross
internally.

**Costs.** Every backtest uses one fixed table:

- **Commission and fees:** no commission; a 0.3 bp fee on sells.
- **Half-spread:** 1 bp for ETFs trading over $500M a day and 5 bp for other
  ETFs. Stocks pay 3, 6 or 12 bp by market-cap rank (1-200, 201-500,
  501-1,000), with half the Corwin-Schultz estimate as a floor.
- **Impact:** `σ_d · √(q / ADV)`.
- **Borrow:** a short position pays 100 bp a year on its absolute value,
  accrued at each close (÷ 252) and charged to cash. Long books pay none.
- **Era multipliers:** spread and impact are tripled before April 2001 and
  doubled in Sep 2008-Jun 2009 and Mar-Apr 2020.
- **Stress runs:** every backtest is also re-run at 2× and 3× costs.

## Choosing a template

| Template | Label | Family | Universe | Rebalance | Use it for |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `trend_ensemble` | T1 | Trend | List, 1-50 tickers | Daily | The flagship diversifier: multi-asset trend following, vol-targeted |
| `sma_timing` | T2 | Trend | List, 2-30 tickers | Monthly | A simple baseline. Its claim is a smaller drawdown, not a higher return |
| `momentum_rotation` | T3 | Trend | List, 4-30 tickers | Monthly, 1/2/4 tranches | A concentrated top-K rotation across asset classes or sectors |
| `multi_factor` | F1 | Factor | Rule, or a list of ≥ 50 | Monthly, 4 tranches | The flagship stock book: value, momentum, quality and low volatility |
| `conservative_formula` | F2 | Factor | Rule only | Quarterly, 1 or 3 tranches | A defensive 100-stock low-vol book |
| `residual_momentum` | F3 | Factor | Rule, or a list of ≥ 50 | Monthly | Stock momentum with the factor exposure regressed out |

The three frozen **presets** (`GET /quant/presets`, created 2026-11-30, never
edited):

| Preset | Members | Fits |
| :--- | :--- | :--- |
| `multi_asset_20` | SPY IWM EFA EEM EWJ (equity) · VNQ RWX (real estate) · TLT IEF SHY LQD HYG TIP EMB BWX (bond) · GLD SLV DBC USO (commodity) · UUP (currency) | T1, T2, T3 |
| `sector_spdrs_11` | The eleven Select Sector SPDRs (XLB … XLY) | T1, T2, T3 |
| `us_stocks_rule` | Point-in-time US common stocks, one share class per company, price ≥ $5, 63-day median dollar volume ≥ $5M, top `universe_top_n` by market cap | F1, F2, F3 |

**Prefer a preset to a custom list.** A preset was fixed before any result was
seen. A custom list is stored with `hindsight_selected = true` because a list
you picked after seeing what did well is a selection bias the statistics
cannot remove.

## The six templates

Each section gives the rule, a worked example, the parameters worth knowing,
the optional rules and when the template fails. All bounds come from
`catalog/params.py`, and the API rejects any value outside them (422).

### T1 `trend_ensemble`

**Edge.** Time-series momentum: markets under-react to slow macro news, then
herding and non-profit-seeking flows such as hedgers, pension rebalancing and
CTA de-risking extend the move. It persists because the returns come in rare
bursts between multi-year droughts that push capital out.

**Rule.** Every session, for each member with ≥ 512 sessions of history:

1. **Nine raw signals**, each normalised by daily vol `σd = σ*/√252`:
   - **EWMAC(f, s)** for (16,64), (32,128) and (64,256):
     `(EMA_f(P) − EMA_s(P)) / (P · σd)`.
   - **Breakout(N)** for 40, 80 and 160: the position of `P` in its N-day
     range, `(P − mid) / (hi − lo)`, smoothed by an EMA of span N/4.
   - **TS momentum(L)** for 63, 126 and 252: the log return over L minus
     BIL's, divided by `σd·√L`.
2. **Scale and combine.** Each raw signal is multiplied by a scalar `k_r` so
   that its average absolute value is 10, then clipped to ±20 (`forecast_cap`).
   The nine are averaged and multiplied by the forecast diversification
   multiplier (FDM, ≤ `fdm_cap`), which corrects for their correlation. The
   result is clipped to ±20 again. In `short_mode = "flat"` (the default) a
   negative forecast becomes 0.
3. **Size.** `base = (σ_tgt / σ*) · w_bucket · IDM` is the position at
   forecast 10, where:
   - `w_bucket = 1 / (n_buckets · n_in_bucket)`, so every asset class gets
     equal risk;
   - IDM is the instrument diversification multiplier, at most `idm_cap`.

   `x = clip(F/10 · base, ±position_cap)`, and if the sum of `|x|` exceeds
   `gross_cap` everything is scaled down to it.
4. **Buffer.** With `h` the held weight and `band = buffer · |base|`:
   - if `F = 0` the target is 0;
   - if `|x − h| ≤ band` the position is left alone;
   - otherwise trade to the near edge of the band.

FDM, IDM and the scalars use data up to *t − 1* only. The rule is
state-based, so a missed session corrects itself the next day.

**Worked example** on `multi_asset_20`. The five asset-class buckets hold 5
equity, 2 real-estate, 8 bond, 4 commodity and 1 currency fund, so SPY's
`w_bucket = 1/(5·5) = 0.04` and UUP's `1/(5·1) = 0.20`. Take IDM = 1.8:

| | SPY | UUP |
| :--- | ---: | ---: |
| σ\* | 0.16 | 0.08 |
| `base = (0.10/σ*) · w_bucket · 1.8` | 0.045 | 0.45 |
| Forecast F | 12 | 20 |
| `x = F/10 · base` | 0.054 | 0.90 → **0.30** (capped by `position_cap`) |
| Band = 0.10 · base | 0.0045 | 0.045 |

If SPY is held at 0.050, `|0.054 − 0.050| = 0.004` is inside the band, so
nothing trades. Held at 0.040 the gap is 0.014, so the target becomes
`0.054 − 0.0045 = 0.0495`: it trades to the band's edge, not to `x`. UUP shows
why `position_cap` exists: a low-vol single-member bucket would otherwise
take most of the book.

**Parameters worth knowing**

| Parameter | Default | Bounds | Effect |
| :--- | ---: | :--- | :--- |
| `vol_target` | 0.10 | (0, 0.25] | Risk per position at forecast 10. The main risk dial |
| `ewmac_multiplier` · `breakout_multiplier` · `tsmom_multiplier` | 1.0 | 0.5-1.5 | Stretch or shrink each rule family's lookbacks together |
| `position_cap` | 0.30 | (0, 1] | Largest weight in one instrument |
| `gross_cap` | 1.0 | (0, 1] | Sum of absolute weights. Usually binding, so the book is rarely levered |
| `buffer` | 0.10 | 0-0.5 | No-trade band as a fraction of `base`. Higher trades less but tracks worse |
| `forecast_cap` · `fdm_cap` · `idm_cap` · `idm_window_weeks` | 20 · 2.5 · 2.5 · 104 | | Forecast scaling, rarely worth touching |
| `scalar_mode` | `estimated` | `estimated` / `fixed` | `fixed` uses literature scalars, a check on the estimated ones |
| `short_mode` | `flat` | `flat` / `short` | `short` is backtest-and-paper only |

**Optional rules** (each off by default):

| ID | Flag | What it does |
| :--- | :--- | :--- |
| X1 | `x1_vol_brake` | When the deployment's 20-session vol exceeds 1.5 × `vol_target`, scale every target by `vol_target/σ20`, ignoring the buffer. Restore once the 63-session vol is back to target |
| X2 | `x2_fast_veto` | Cap a long at half its base when EWMAC(16,64) and Breakout(40) are both ≤ 0, cutting the giveback when a trend turns |
| Q1 | `q1_dead_zone` (+ `dead_zone`, 5) | No new position or increase unless `abs(F) ≥ dead_zone`; reductions are always allowed |

**Fails when** markets are trendless or mean-reverting, on V-shaped reversals,
and in slow, choppy bear markets. **Refuses** cash-like tickers (BIL, SGOV,
SHV, …): a T-bill fund has no trend, and its σ\* sits on the floor, so it
would absorb the risk budget.

### T2 `sma_timing`

**Edge.** Volatility clustering: regimes below the moving average have higher
vol and a lower Sharpe, so stepping aside improves *risk-adjusted* return.
The strategy is widely known, so treat any raw-return edge as decayed and test
only its claim to cut drawdowns.

**Rule.** At each month end, each member is **on** if its total-return price
is **strictly** above the mean of its last `sma_months` month-end prices.
Equality counts as off. With fewer months of history, or a status other than
OK, the member is off.

- `equal`: `w = on / N`.
- `invvol`: `w = on · (1/σ*) / Σ_all N (1/σ*)`. The denominator runs over
  all N members, not only the active ones, so a mostly-off book is mostly
  cash.
- Whatever is not allocated goes to BIL, which must not be in the list.

**Worked example.** Take SPY, EFA, TLT and GLD with `sma_months = 10`. At the
month end SPY and GLD are above their averages and EFA and TLT are below:

| | SPY | EFA | TLT | GLD | BIL |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `equal` | 25% | 0 | 0 | 25% | 50% |
| σ\* | 0.16 | 0.18 | 0.14 | 0.15 | |
| `invvol` | 24.4% | 0 | 0 | 26.0% | 49.6% |

With Q1 on (`band = 0.02`), an unheld SPY with an average of 100 needs a
month-end close above 102 to enter, and a held one only exits below 98.

**Parameters:** `sma_months` (10; 3-24), `weighting` (`equal` / `invvol`),
and the σ\* constants.

**Optional rules:**

| ID | Flag | What it does |
| :--- | :--- | :--- |
| X1 | `x1_weekly_exit` | Check the rule at each week end for **exits only**. Entries stay monthly, and exposure to a crash falls from up to a month to up to a week |
| X2 | `x2_atr_stop` (+ `atr_multiple` 3, `atr_window` 20) | Exit when the close falls below the highest close since entry minus k × ATR. Re-enter only at a month end that is on |
| Q1 | `q1_band` (+ `band` 0.02) | Hysteresis band around the average. It removes the whipsaw round trips that are this strategy's main source of loss |

**Fails** on whipsaw around the average and on a crash inside a month.
**Refuses** cash-like tickers.

### T3 `momentum_rotation`

**Edge.** Cross-asset momentum: allocation committees rebalance slowly and
chase performance with a lag. Benchmarked capital cannot concentrate in three
holdings, because the tracking error is career risk.

**Rule.** At each rebalance:

```text
S[s]  = mean over w ∈ {63,126,252} of (P[d]/P[d−w] − 1)      # a mean of simple returns
S_c   = the same for BIL
keep  = current holdings ranked ≤ top_k + hold_buffer AND S > S_c
fill  = the best-ranked others with S > S_c, up to top_k − |keep|
weight 1/top_k each (equal) or inverse-vol inside the slots; empty slots → BIL
```

The absolute filter (`S > S_c`) always wins over the hold buffer. With
`tranches` = 2 or 4, the book is split into sub-books that rebalance on
different week ends of the month. That reduces *timing luck*: the chance that
results depend on which day of the month you happen to trade.

**Worked example** on `sector_spdrs_11` (`top_k = 3`, `hold_buffer = 1`). BIL
returned 1.2%, 2.4% and 4.8% over the three windows, so `S_c = 2.8%`. The
current holdings are XLK, XLF and XLV:

| Rank | Ticker | 63d / 126d / 252d | S | Outcome |
| ---: | :--- | :--- | ---: | :--- |
| 1 | XLK | 5% / 10% / 25% | 13.3% | **keep** (held, rank ≤ 4) |
| 2 | XLE | 8% / 4% / 12% | 8.0% | **fill** |
| 3 | XLI | 3% / 6% / 9% | 6.0% | not added: the slots are full |
| 4 | XLF | 2% / 5% / 7% | 4.7% | **keep**: held, inside the buffer, beats cash |
| 6 | XLV | 1% / 3% / 6.5% | 3.5% | sold (rank > 4) |

The new book is XLK, XLF and XLE at ⅓ each. XLF survives over the
higher-ranked XLI because of `hold_buffer`, which saves a round trip for a
marginal gain. In a bear market where only one sector beats cash, the book is
⅓ in that sector and ⅔ in BIL.

**Parameters:**

| Parameter | Default | Bounds | Notes |
| :--- | ---: | :--- | :--- |
| `top_k` | 3 | 1-15, and ≤ ⌊N/2⌋ | With 11 sectors at most 5. A list too short for `top_k` is refused at create (422) |
| `hold_buffer` | 1 | 0-5 | Keep a holding while its rank is ≤ `top_k + hold_buffer` |
| `window_multiplier` | 1.0 | 0.5-1.5 | Scales 63/126/252 together |
| `weighting` | `equal` | `equal` / `invvol` | |
| `tranches` | 1 | 1, 2, 4 | 4 for the least timing luck |

**Optional rules:**

| ID | Flag | What it does |
| :--- | :--- | :--- |
| X1 | `x1_slot_crash` | Move a slot to BIL when its return since the rebalance is below `−2·σ*·√(n/252)` |
| X2 | `x2_weekly_filter` | At each week end, a holding whose 63-day return trails BIL's moves to BIL |
| Q1 | `q1_consistency` | A candidate enters only if **every** window beats cash, not just the mean |

**Fails** at turning points and on concentration in three holdings.
**Refuses** cash-like tickers.

### F1 `multi_factor`

**Edge.** Value (distress risk and over-extrapolation), momentum
(under-reaction), quality (mispriced profitability and over-investment) and
low volatility (leverage constraints and benchmarked managers' taste for high
beta). It persists because much of the return is in the costly short leg, and
long factor droughts force capitulation. A long-only book harvests part of
it.

**Rule.** At each tranche's rebalance:

1. **Universe Uv.** Common stocks, one class per company, unadjusted price
   ≥ $5, 63-day median dollar volume ≥ $5M, market-cap rank ≤ 1,000. Current
   holdings are kept to rank 1,100 (`rank_buffer_ratio`), so a stock drifting
   across the boundary does not churn.
2. **Fundamentals.** The latest trailing-twelve-month (TTM) row published at
   least `fundamentals_lag` sessions ago, for a period no older than
   `stale_months`. Nothing is read before it was public.
3. **Metrics, winsorised at p1/p99, z-scored within sector:**
   - **Value:** E/P, B/P, FCF/P and EBIT/EV (EBIT/EV is skipped for
     financials and when EV ≤ 0).
   - **Momentum:** 12-1 momentum, `P[d−21]/P[d−252] − 1`.
   - **Quality:** gross profit / assets, and minus asset growth.
   - **Low vol:** minus the 252-day standard deviation of returns.
4. **Styles.**
   - VALUE is the mean z of at least 2 value metrics, and QUALITY the mean z
     of at least 1.
   - A stock needs at least 3 of the 4 styles to be eligible. A missing style
     scores 0.
   - Each style is re-z-scored, and the weighted mean (`weight_*`) is
     re-z-scored into the composite.
5. **Hysteresis.** Rank by composite. A new name enters in the top `enter`
   (20%), and a holding stays while it is in the top `exit` (30%).
6. **Weights.** Equal weights, then the per-name cap `max(2%, 1.5/n)`, then the
   sector cap (the sector's cap weight in Uv + 5 pp). Anything left over goes
   to BIL.

The deployment holds the mean of four tranche books, each rebalanced on a
different day of the month (0, 5, 11 and 16 sessions before the month end for
a 21-session month).

**Worked example**, one stock's style scores. This is a simplification: the
code re-z-scores each style across the eligible names, the missing style's 0
included, before averaging and re-z-scoring the composite.

| Style | Inputs (sector z) | Style score |
| :--- | :--- | ---: |
| Value | E/P 0.8, B/P 1.2, FCF/P missing, EBIT/EV 0.4 | 0.80 (three of four present) |
| Momentum | 12-1 momentum | 1.50 |
| Quality | GPA 0.3, asset growth −0.1 | 0.10 |
| Low vol | missing (too few returns) | 0 (still eligible: 3 of 4 present) |
| **Equal-weighted mean** | | **0.60** |

With 900 eligible names, a new stock must rank in the top 180 to enter, and a
holding is sold once it falls below rank 270. **Sector cap example:** if
technology is 25% of Uv's market cap, its limit is 30%. If the equal-weight
book put 40% there, the technology names are scaled down to 30%, and the
10-point excess is spread over names in sectors under their limits. Any
excess that cannot be placed goes to BIL.

**Parameters:**

| Parameter | Default | Bounds | Notes |
| :--- | ---: | :--- | :--- |
| `universe_top_n` | 1,000 | 50-3,000 | Universe size by market cap |
| `price_min` · `adv_min` | 5 · 5,000,000 | ≥ 0 | Tradability floors |
| `enter` · `exit` | 0.20 · 0.30 | `exit ≥ enter` | Wider gap, less turnover |
| `cap_floor` · `cap_multiple` · `sector_slack` | 0.02 · 1.5 · 0.05 | | Concentration limits |
| `weight_value` · `_momentum` · `_quality` · `_lowvol` | 1 each | 0-5, sum > 0 | Style tilts, renormalised |
| `momentum_lookback` · `momentum_skip` · `lowvol_window` | 252 · 21 · 252 | | |
| `fundamentals_lag` · `stale_months` | 3 · 15 | 0-30 · 3-36 | Point-in-time guard |
| `tranches` | 4 | 1-4 | |
| `sector_neutral` | true | | `false` is the robustness check |
| `long_short` | false | | Backtest only |

**Optional rules:**

| ID | Flag | What it does |
| :--- | :--- | :--- |
| X1 | `x1_idio_crash` | Sell when the 21-session return relative to the stock's sector is below `−3·σ_idio·√(21/252)`. Single-name blow-ups tend to keep falling |
| X2 | `x2_vol_managed` | Exposure `min(1, σ_ref/σ_21)`; restored once the 63-day vol is back to σ_ref |
| Q1 | `q1_deal_pinned` | Exclude a stock whose 21-day vol is below 0.3 × its 252-day vol and whose 21-day return is within ±2%. That is the footprint of a pending cash takeover, which looks like a perfect low-vol name with capped upside |

**Fails** in growth bubbles, junk rallies, risk-on rallies and rate shocks.
A single style being negative for years (value in 2017-20) is historically
normal and is not on its own evidence that the edge has gone.

### F2 `conservative_formula`

**Edge.** Low volatility plus net payout yield (dividends and net buybacks)
plus momentum to avoid value traps. A 100-stock low-vol book has high
tracking error to the index and lags speculative rallies, so benchmarked
capital cannot hold it at scale.

**Rule.** At the end of March, June, September and December:

1. Take Uv as in F1, without the rank buffer.
2. Keep the lowest-volatility half (`keep_lowvol`), measured over 36 monthly
   returns (at least 30 needed).
3. Inside that half, rank 12-1 momentum and net payout yield, where 1 is best
   and exact ties share the average rank.
4. Score = the average of the two ranks, lowest first. Ties go to the lower
   vol.
5. Hold the best `n_hold` (100) at 1% each. With `sector_cap =
   "capweight_plus"`, cap each sector at its cap weight + 10 pp. Leftover goes
   to BIL.

**Worked example.** Stock A ranks 10th on momentum and 40th on payout, a score
of 25. Stock B ranks 30th and 18th, a score of 24, so B is ahead. Two average
ranks beat one standout rank, which is the point of the formula.

**Parameters:**

| Parameter | Default | Bounds |
| :--- | ---: | :--- |
| `keep_lowvol` | 0.5 | (0, 1] |
| `n_hold` | 100 | 10-500 |
| `vol_months` | 36 | 12-60 |
| `momentum_months` | 12 | 3-24 |
| `tranches` | 1 | 1 or 3; 3 staggers three quarterly books across the months |
| `sector_cap` | `none` | `none` / `capweight_plus` |
| `sector_slack` | 0.10 | 0-1 |

It also takes F1's universe parameters. There is no hysteresis, so turnover is
high by design.

**Optional rules:**

| ID | Flag | What it does |
| :--- | :--- | :--- |
| X1 | `x1_idio_crash` | As F1's X1 |
| X2 | `x2_sector_drawdown` | Cut a sector that trails the cap-weighted universe by more than 15% over 63 sessions to its universe weight, until the next rebalance. Aimed at the bond-proxy sectors in a rate shock |
| Q1 | `q1_payout_coverage` | Exclude a stock whose TTM payouts exceed 1.5 × TTM free cash flow, or which pays out with FCF ≤ 0, since those payouts are funded by debt or asset sales |

**Fails** in speculative rallies, under mega-cap tech leadership and on rate
shocks to bond proxies. The universe is rule-only: F2 takes no ticker list.

### F3 `residual_momentum`

**Edge.** Firm-specific momentum. Markets under-react to company news, and
removing the market, size and value moves strips out what causes ordinary
momentum crashes. It is less crowded because it needs regression
infrastructure.

**Rule.** At each month end *m*, for each stock in Uv:

```text
y = monthly return − BIL's, months m−36 .. m−1     (≥ 30 observations)
X = [1, MKT−RF, SMB, HML]                         (in-house factors)
β = least squares;  ε = y − Xβ
e = ε over months m−12 .. m−2                     (≥ 9 observations)
score = Σe / std(e)                               # a t-statistic-like residual momentum
```

Rank by score, apply F1's 20%/30% hysteresis, equal-weight, and apply F1's
name and sector caps. Leftover goes to BIL.

**Worked example.** Eleven residuals, in %: 1, 2, −0.5, 1.5, 1, 0.5, −1, 2, 1,
0.5, 1. Their sum is 9.0 and their sample standard deviation is 0.93, so the
score is **9.68**. A stock with the same 9% residual gain from one 9% jump
and ten zeros has a standard deviation of 2.71 and scores only 3.3. Smooth
outperformance outranks a single spike. With Q1 on, 9 of the 11 months share
the score's sign (≥ 7 needed), so the first stock passes and the
one-jump stock is dropped.

**Parameters:** `regression_months` (36; 12-60), `min_regression_obs` (30),
`ranking_months` (11; 3-24), `min_ranking_obs` (9), plus F1's universe,
hysteresis and cap parameters. Each minimum must not exceed its window.

**Optional rules:**

| ID | Flag | What it does |
| :--- | :--- | :--- |
| X1 | `x1_vol_scaling` | Exposure `min(1, 0.12/σ_126)` on the deployment's own returns |
| X2 | `x2_panic_brake` | Cap exposure at 50% while the universe's 24-month return is negative **and** its 21-day vol is above its 10-year 90th percentile. That is momentum's crash state: the rebound after a bear market |
| Q1 | `q1_info_continuity` | Require ≥ 7 of the 11 residual months to share the score's sign, which drops scores built from one or two jumps |

**Fails** in violent junk rallies, though more mildly than raw momentum. The
post-2011 evidence for it is thin.

## Configuring a deployment

The `/quant.html` page drives every step below. The same calls are available on
`/api/quant` (the admin, or a Quant superuser for research; `QUANT_ENABLED` on).

### 1. Create it

```json
POST /api/quant/deployments
{
  "name": "Trend - multi-asset",
  "template": "trend_ensemble",
  "params": {},
  "universe": {"kind": "preset", "preset": "multi_asset_20"},
  "offline_trials": 0
}
```

- **`params`** are checked against the template's model. A missing key takes
  its default, and an unknown key or out-of-bounds value is a 422. `{}` and
  the full defaults hash identically.
- **`universe`** is `{"kind": "preset", "preset": …}` or
  `{"kind": "custom", "tickers": [...], "asset_classes": {...}}`. Custom
  lists are checked ticker by ticker (`POST /quant/tickers/validate`). A list
  is refused for unknown, delisted, too-short-history, illiquid or too-new
  ETFs, leveraged or inverse funds, cash-like funds (trend templates only),
  and anything Alpaca cannot trade. `asset_classes` overrides the curated
  class, which matters for T1's buckets.
- **Presets are checked too.** A preset is frozen, but the instrument
  reference behind the rules is refreshed, so a preset can later fail one,
  the liquidity rule for instance. When a universe is chosen at the Universe
  step, the wizard checks it against the rules Create applies, liquidity and
  broker included (`POST /quant/universe/check`), refusals first
  and warnings apart, each named by its rule family. While the broker has not
  checked a fund, the broker rule reads as a warning (`alpaca_unchecked`), not
  a pass. Beside a broker-rule issue, "Check at the broker" queues a
  read-only lookup (`POST /quant/tickers/broker-check`, a `broker_check`
  job, one at a time and at most six an hour): the worker asks Alpaca whether each fund is tradable
  and fractionable, records the answer, and the step checks the universe
  again. It needs both Alpaca paper keys in the worker's environment, not
  paper trading itself, and places no order.
- **"Use this preset without the refused tickers".** When a list preset is
  refused over named tickers only and the rest passes, the wizard offers it
  (`{"kind": "derived", "preset": …, "drop": [...]}`). The result is a
  **custom list**: it keeps the `hindsight_selected` label, like any list
  chosen after the preset was fixed, and is its own trial family (below). The
  version records the preset, its frozen date, each dropped ticker with the
  rule that dropped it, and the reference date (`universe_provenance`,
  immutable), so the audit trail shows a rule removed the ticker, not its
  performance. The server re-derives the refused set; a `drop` that no longer
  matches it is refused (`universe_drop_stale`). It does not change how the
  list is judged.
- **`offline_trials`** is how many configurations you tried outside the app
  before this one. It feeds the deflated Sharpe ratio, so be honest.

Before Create, the page asks `POST /quant/deployments/preview` for the config
hash and names any version that already holds it ("This configuration already
exists"). Creating it anyway is allowed, but it is the same configuration run
again.

**Every distinct configuration is a trial.** The validation protocol counts
trials per family (template + preset or ticker set): each distinct
`config_hash` once, plus each hash's largest declared `offline_trials` (not
their sum), later holdouts and, once a version with a configuration new to
the family is created after it, a finished sensitivity grid's points. An
identical re-run, or a new deployment repeating a configuration the family
already has, adds no trial. Each grid configuration counts once across the
family's grids; the default point, the cost-stress points and a point whose
parameters a counted version already has never count (a grid stored without
its results counts its points less one). Re-running an older version can
therefore face a smaller N than it did when judged; stored verdicts are not
recomputed. It deflates the
Sharpe for them, so ten tweaked versions need a far better backtest to pass
than the published defaults would. A typed or derived list is a family of its
own (its sorted ticker set; `family_key` in
`server/quant_worker/catalog/family.py`), so the trials and holdouts already
run on the source preset are not counted against it; the version card and
its reports still say when the source preset's family used its holdout
("<preset>'s family used its holdout on <date> by <deployment> (version
n)"; `source_holdout` in the API), for display only. If you tried
configurations on the preset before deriving the list, enter them as
`offline_trials`.

### 2. Pre-register it

```json
PUT /api/quant/deployments/{id}/preregistration
{
  "hypothesis": "Multi-asset trend following at a 10% vol target earns a positive Sharpe after costs with a smaller drawdown than SPY, mainly in prolonged equity bear markets.",
  "metrics": ["return_risk.sharpe", "drawdown.max_dd", "benchmark.equity.correlation"],
  "gates": {"dsr_min": 0.97},
  "max_drawdown_limit": 0.25,
  "published_sharpe": 0.7,
  "published_source": "The paper, universe and period you are citing"
}
```

- **Write-once.** The pre-registration belongs to the current version and can
  never be replaced (409 `preregistration_locked`). A database trigger
  enforces it.
- **`max_drawdown_limit`** is required, in (0, 1]. Choose the drawdown you
  would actually sit through, **not** a figure from a backtest you have
  already seen.
- **`gates`** may only **tighten** the defaults: a `*_min` may rise and a
  `*_max` may fall. `GET /quant/catalog` lists them.
- **`metrics`** are diagnostic keys such as `return_risk.sharpe`,
  `drawdown.max_dd` or `signal.ic_t_nw`.
- **`published_sharpe`** and **`published_source`** are optional but go
  together. The version is then judged against 50% of the published figure,
  the usual post-publication decay. The figure above is a placeholder: use
  the one from your own source.

### 3. Backtest and read the verdict

```json
POST /api/quant/backtests
{"deployment_ids": ["<id>"], "mode": "single"}
```

The modes:

| Mode | What it does |
| :--- | :--- |
| `single` | The full validation protocol on one version. It queues the ±20% sensitivity grid at low priority, and the verdict waits for the grid |
| `walk_forward` | Consecutive 12-month out-of-sample windows after a 36-month warm-up |
| `combined` | Two to ten deployments in one netted book: the correlation and the combined drawdown |
| holdout (`POST /quant/backtests/{id}/holdout`) | The sessions after the latest end date of any finished backtest in the family, to the snapshot's last session - at least 756 (about three years). Every other mode ends 756 sessions before the snapshot's end, and never later than the family's first finished run did, so the boundary stays put as data grows. Run **once** per version: a second attempt is refused, a window shorter than 756 sessions (a run has seen part of it) is refused, and each holdout after the family's first counts as a trial |

**The holdout is spent per family.** Once any version in a family has run its
holdout, that window is no longer out-of-sample for the family. The deployment
and every report in the family say so ("Holdout used on <date> by
<deployment>"; `family_holdout` in the API), including on versions that have
not run one themselves.

The verdict counts **hard gates**. All of them passing gives `validated`,
exactly one failing gives `unvalidated`, and two or more failing, or PBO
above 0.5, give `rejected`:

| Gate | Passes when (default) | Applies to |
| :--- | :--- | :--- |
| Deflated Sharpe (`dsr`) | ≥ 0.95 | all |
| Probability of backtest overfitting (`pbo`) | ≤ 0.20 | all |
| Bootstrap Sharpe 5th percentile | > 0 | all |
| Break-even cost multiple | ≥ 3× | all |
| Execution lag 2 vs 1 Sharpe | ≥ 0.70 | all |
| Sharpe at 2× costs | > 0 | all |
| Walk-forward positive windows | ≥ 60% | all |
| Placebos (random walk, shuffles, random signals) | behave, and ≥ 95th percentile | all |
| Max drawdown | ≤ your `max_drawdown_limit` | all |
| Plateau, one-at-a-time | R ≥ 0.7 at ±10% and ≥ 0.5 at ±20% for every parameter, adjacent steps < 0.3, no sign change | all |
| Plateau, heatmaps | ≥ 60% of each heatmap's valid cells have R ≥ 0.5 | all |
| Plateau, joint | ≥ 90% of the 200 joint draws have Sharpe > 0, and their median R ≥ 0.7 | all |
| Leave-one-out minimum Sharpe | > 0 | trend |
| Beats the average-exposure benchmark | true | trend |
| 80% subsamples positive | ≥ 90% | factor |
| Factor alpha t-stat | ≥ 2.0 | factor |
| Signal IC t-stat (Newey-West) | ≥ 2.0 | factor |

A missing value fails its gate: the default answer is reject. The sensitivity
grid is a robustness check, not a search. Until the grid has run, the gates
that need it - PBO and the three plateau criteria, and the DSR while its
trial-Sharpe variance waits for the grid - read **pending**, as do a
walk-forward run's robustness and placebo gates, which it never computes. A
pending gate has not been computed: it is neither passed nor failed, and no
verdict is given while any gate is pending. The grid's final evaluation leaves
none pending, so there a missing value fails as above.

A run's verdict reads **Pending** only while one can still come. A run that
will never get one reads **Not judged**, with the reason: the backtest failed,
its sensitivity grid failed or was never queued, or it is a walk-forward or
combined run. Each report also shows the data snapshot the run read (its
session date and status) and the non-blocking warnings that snapshot passed
with. A stock (factor-family) report wears a **Data-quality flag** beside the
verdict, with each reason, when its snapshot's unexplained price moves exceed
0.5% of the equity-price rows, or its unresolved-ticker rows exceed 1% of any
stock dataset's rows (`data_quality` in the API). The flag is display only:
it changes no verdict, gate or readiness check.

**Reading the DSR.** The deflated Sharpe tests the run's Sharpe against
**SR0**, the Sharpe the best of the family's N trials would show by luck alone;
SR0 grows with N and with the variance of the trials' Sharpes. The report shows
"Benchmark Sharpe SR0", "Variance of trial Sharpes" and "DSR method" (where
that variance came from - a declared figure, the family's trials or the
sensitivity grid's default points - and over how many Sharpes). A run judged
before the method was recorded, with N > 1 and a stored SR0 of exactly 0, read
a missing variance as 0 and deflated nothing: its DSR is its PSR, and the
report labels it "DSR not deflated (pre-fix method)". Its stored verdict is
unchanged; run the backtest again for a deflated one. A version whose result depends on
the exact parameter value fails the plateau gates even when its headline
Sharpe looks good.

### 4. Set the risk and the money

- **Dollar limits** (`PUT /quant/deployments/{id}/limits`):
  - `allocated_capital`, `max_order_notional`, `max_daily_notional` and
    `max_position_notional`.
  - An order may not exceed the daily limit, and a position may not exceed the
    capital.
  - Raising any of them later needs a step-up.
- **Global limits** (`PUT /quant/limits`):
  - `total_capital_cap`, `max_order_notional`, `max_daily_notional`,
    `max_active_deployments` and `account_vol_target` (0.10).
  - The worker's `QUANT_MAX_*` environment ceilings sit under both layers, and
    the tightest of the three binds.
- **Risk thresholds** (`PUT /quant/deployments/{id}/risk`). The defaults are
  sensible, and loosening any of them needs a step-up:

| Threshold | Default | Effect |
| :--- | :--- | :--- |
| `stop_loss_pct` | off | Sell a position this far below its average entry price |
| `trailing_stop_kind` / `_value` | off | `pct` (a fraction) or `atr` (k × ATR20) below the highest close since entry |
| `reentry_cooldown_sessions` · `losing_stop_cooldown_sessions` | 5 · 31 | The wait after a stop. The 31 applies after a losing stop in a taxable account |
| `stop_check` | `close` | `intraday` polls every 2 minutes |
| `drawdown_ladder` | on | Full exposure to a −10% drawdown, falling linearly to 25% at −25% |
| `daily_loss_pct` | 0.05 | Pause on a 5% daily loss |
| `vol_breach_multiple` | 1.5 | Scale down when the 20-day vol exceeds 1.5 × budget |
| `breakdown_multiple` · `active_breakdown` | 1.25 · on | Pause at 1.25 × the backtest's worst drawdown |

Leave position stops **off** for the trend templates unless a pre-registered
test says otherwise: their exits are already in the rule. Each stop changes
what the backtest measured.

### 5. Shadow, then paper

1. **`POST …/shadow`** needs a pre-registration and a succeeded backtest of
   the current `config_hash` on a passed snapshot. It re-runs the book daily
   and never touches the broker.
   Shadowing a `paused` deployment resumes it, which is the admin's alone; a
   research-access superuser gets 403 and the page does not offer it.
2. **`POST …/activate`** (always needs a step-up) moves the deployment to
   paper. It also needs:
   - `QUANT_PAPER_TRADING_ENABLED` set to `true` for both the API and the
     worker (the API republishes its value to the worker every minute as a
     five-minute lease, so turning it off and restarting every API
     process - or stopping them - stops the worker sending orders);
   - the kill switch released;
   - a finished verdict;
   - dollar and global limits set;
   - capital available under the cap;
   - room under `max_active_deployments`.

   The verdict is shown as a label and does not block activation, but
   activating a `rejected` version defeats the protocol's purpose, so it
   needs a written reason as well (`{"override_reason": …}`, 20 to 500
   characters). The reason is stored beside the verdict and in the audit
   log, and the detail shows "At activation: Rejected - override: <reason>".
3. **Ramp.** A paper deployment trades 25% of its target and rises 25 points
   for each completed month whose tracking error against shadow stays inside
   its 2% band.
4. **Dry run.** The first rebalance after every activation is always a dry
   run.
5. **Monthly kill statistics.** A monitoring job compares paper returns with
   the backtest: a bootstrap envelope, a CUSUM test and the template's
   mechanism statistic. It can pause the deployment, propose halving its
   capital, or stop it. At Sharpe ratios of 0.3-0.6, telling a dead edge from
   bad luck takes about three years, so during paper trading only the
   implementation checks can realistically fire.

Editing `params`, `universe` or `offline_trials` (`PATCH`) writes a **new
version**. It needs its own pre-registration and backtest, and counts as
another trial.

## Recommended setups

**A first pair.** `trend_ensemble` on `multi_asset_20` plus `multi_factor` on
`us_stocks_rule`, both at defaults. Run each `single`, then one `combined`
run of the two. Keep the pair only if their combined-backtest return
correlation is below 0.5. Five of the six templates load on momentum, so two
of them together may diversify less than their names suggest.

| Goal | Template | Universe | Starting configuration |
| :--- | :--- | :--- | :--- |
| Crisis diversifier | `trend_ensemble` | `multi_asset_20` | Defaults |
| Simple drawdown control | `sma_timing` | `multi_asset_20` or `sector_spdrs_11` | Defaults; Q1 `q1_band` as a second, separately registered version |
| Concentrated rotation | `momentum_rotation` | `sector_spdrs_11` | Defaults; `tranches: 4` as a second version to measure timing luck |
| Core stock book | `multi_factor` | `us_stocks_rule` | Defaults (four tranches, sector-neutral) |
| Defensive stocks | `conservative_formula` | `us_stocks_rule` | Defaults; `sector_cap: "capweight_plus"` is a second version worth comparing |
| Momentum without crashes | `residual_momentum` | `us_stocks_rule` | Defaults; X2 `x2_panic_brake` as its own trial |

**Good practice:**

- **Change one thing per version.** If an optional rule helps, its own version
  shows it. Two changes at once cannot be told apart, and both are charged as
  trials.
- **Never tune on the holdout.** Run it once, at the end, on the version you
  mean to trade.
- **Size by risk, not dollars.** `vol_target` (T1) and the account's
  `account_vol_target` set the risk. Dollar limits are a safety net.
- **Keep the universe fixed.** Swapping tickers after seeing results is
  hindsight. A custom list is labelled `hindsight_selected` for that reason.

## Common refusals

| Response | Cause | Fix |
| :--- | :--- | :--- |
| 422 `preset_not_for_template` | e.g. `us_stocks_rule` with a trend template, or a list preset with F2 | Pick a preset from the "Fits" column above |
| 422 `ticker_validation_failed`, `cash_like` | BIL or SGOV in a T1-T3 list | Remove it: BIL is already the safe asset |
| 422 `universe_drop_stale` | A derived universe's `drop` is no longer exactly the tickers the preset is refused over (the reference changed) | Check the preset again and use the list it offers now |
| 422 `override_reason_required` | Activating a version whose backtest is `rejected` without a reason of at least 20 characters | Write why it should run on paper, or fix the version |
| 422 `broker_check_nothing_to_check` | A broker check where none of the tickers is in the instrument reference | Check the symbols |
| 429 `broker_check_rate_limited` | Six broker checks were queued in the last hour, by anyone | Wait; the oldest stops counting an hour after it was queued |
| 422 `preset_not_refused` | A derived universe from a preset that passes as it is, or from the rule preset | Use the preset itself |
| 422 parameter error | Out of bounds, unknown key, `exit < enter`, `min_regression_obs > regression_months` | Use `GET /quant/catalog` for the JSON Schema |
| 422 on `top_k` | `top_k > ⌊N/2⌋` for T3 | Lower `top_k` or lengthen the list |
| 409 `preregistration_missing` | Backtest or shadow before pre-registering | Step 2 |
| 409 `preregistration_locked` | A second pre-registration on the same version | Change the config (`PATCH`) to make a new version |
| 409 `validation_pending` | Activate before the sensitivity grid finished | Wait for the verdict |
| 409 `holdout_done` | A second holdout of the same version | Not allowed by design |
| 409 `paper_trading_disabled` | `QUANT_PAPER_TRADING_ENABLED` off in the API | [`OPERATIONS.md`](OPERATIONS.md#run-quant-paper-trading) |
