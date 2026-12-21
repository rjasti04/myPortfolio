/**
 * Concise plain-language glossary for quantitative research, statistical
 * validation, and paper-execution terms.
 *
 * Imported exclusively by lazy-loaded shell/page chunks so it adds 0 bytes
 * to the initial entry bundle.
 */

export const QUANT_GLOSSARY = {
  sharpe:
    "Annualised excess return divided by annualised return volatility over the 1–3 month T-bill cash benchmark (BIL).",
  sharpe_lo:
    "Lo (2002) autocorrelation-adjusted Sharpe ratio, correcting for serial correlation in daily returns.",
  sortino:
    "Annualised excess return divided by downside deviation (penalising negative return volatility only).",
  calmar: "Compound annual growth rate (CAGR) divided by worst peak-to-trough drawdown.",
  max_dd: "Deepest peak-to-trough percentage decline from a running high-water mark.",
  dsr: "Deflated Sharpe Ratio (Bailey & López de Prado): probability that true Sharpe beats the best Sharpe expected by luck across all N trials in this family.",
  psr_zero:
    "Probabilistic Sharpe Ratio: statistical confidence that true Sharpe exceeds zero after adjusting for skewness, fat tails, and track-record length.",
  pbo: "Probability of Backtest Overfitting: cross-validated probability that an in-sample winner underperforms out of sample (passes <= 0.20; > 0.50 rejects).",
  min_trl:
    "Minimum Track Record Length: time or sessions required for the observed Sharpe to be statistically significant above zero at 95% confidence.",
  cdar95:
    "Conditional Drawdown at Risk (95%): average depth of the worst 5% of underwater drawdown observations.",
  ulcer:
    "Ulcer Index: root-mean-square drawdown depth capturing both severity and duration spent underwater.",
  nw_t: "Newey-West HAC t-statistic: heteroskedasticity and autocorrelation-robust significance score (>= 2.0 is typically significant).",
  break_even_cost_multiple:
    "Multiplier on modeled spread, market-impact, and borrow costs at which net Sharpe drops to zero (passes >= 3.0×).",
  cost_drag_bp:
    "Annualised return reduction in basis points (1 bp = 0.01%) from spreads, market impact, sell fees, and borrow costs.",
  turnover_annual_one_way:
    "Average one-way portfolio fraction traded per year (100% means turning over the book once per year).",
  n_trials:
    "Total distinct configurations + declared offline trials counted in this strategy family when deflating the Sharpe ratio.",
  hindsight_selected:
    "Custom or derived ticker lists chosen after observing historical performance carry selection bias that statistical tests cannot remove.",
  offline_trials:
    "Number of parameter or universe variations tested outside this desk before creating v1; included in Deflated Sharpe trial counts.",
  ramp: "Paper sizing ramp: starts at 25% of target allocation and steps up 25 percentage points per month while tracking error vs. shadow stays within 2%.",
  internal_cross:
    "Internal cross fill: opposite buy and sell orders from active deployments netted internally without crossing the broker spread.",
} as const satisfies Record<string, string>;

const GLOSSARY_MAP: Record<string, string> = QUANT_GLOSSARY;

export function lookupGlossary(key: string): string | undefined {
  const normalized = key.toLowerCase().trim();
  if (GLOSSARY_MAP[normalized]) return GLOSSARY_MAP[normalized];
  const leaf = normalized.split(".").pop() ?? "";
  if (GLOSSARY_MAP[leaf]) return GLOSSARY_MAP[leaf];
  if (normalized.includes("dsr")) return QUANT_GLOSSARY.dsr;
  if (normalized.includes("pbo")) return QUANT_GLOSSARY.pbo;
  if (normalized.includes("psr")) return QUANT_GLOSSARY.psr_zero;
  if (normalized.includes("ulcer")) return QUANT_GLOSSARY.ulcer;
  if (normalized.includes("cdar")) return QUANT_GLOSSARY.cdar95;
  if (normalized.includes("min_trl")) return QUANT_GLOSSARY.min_trl;
  if (normalized.includes("sharpe_lo")) return QUANT_GLOSSARY.sharpe_lo;
  if (normalized.includes("_t_nw") || normalized.endsWith("alpha_t")) return QUANT_GLOSSARY.nw_t;
  if (normalized.includes("break_even")) return QUANT_GLOSSARY.break_even_cost_multiple;
  return undefined;
}
