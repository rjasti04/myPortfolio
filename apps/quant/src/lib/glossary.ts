/**
 * Concise plain-language glossary for quantitative research, statistical
 * validation, and paper-execution terms.
 *
 * Imported exclusively by lazy-loaded shell/page chunks so it adds 0 bytes
 * to the initial entry bundle.
 */

export const QUANT_GLOSSARY = {
  sharpe:
    "Return above cash for each unit of ups and downs, per year. Cash is the return of short US Treasury bills (BIL).",
  sharpe_lo:
    "The Sharpe ratio corrected for days that tend to follow each other, after Lo (2002). Streaks make a plain Sharpe look better than it is.",
  sortino: "Like the Sharpe ratio, but it only counts the downs.",
  calmar: "Growth per year (CAGR) divided by the deepest fall.",
  max_dd: "The deepest fall from a high point to the low that followed it.",
  dsr: "Deflated Sharpe ratio (Bailey and López de Prado): the chance that the true Sharpe beats the best one luck alone would give across all trials in this family.",
  psr_zero:
    "Probabilistic Sharpe ratio: the chance that the true Sharpe is above zero, given how long the record is and how extreme its days are.",
  pbo: "Probability of backtest overfitting: how often the settings that looked best on one part of history did worse than average on the rest. Up to 0.20 passes, and above 0.50 fails the strategy.",
  min_trl:
    "Minimum track record length: how long a record must be before this Sharpe is above zero with 95% confidence.",
  cdar95: "Conditional drawdown at risk: the average depth of the worst 5% of days spent below a high point.",
  ulcer: "Ulcer index: how deep the falls are and how long they last, in one number. Lower is better.",
  nw_t: "A t-statistic that allows for streaks and uneven volatility (Newey-West). 2 or more usually counts as real.",
  break_even_cost_multiple:
    "How many times higher the costs could be before the Sharpe drops to zero. 3 times or more passes.",
  cost_drag_bp: "Return lost to costs each year, in basis points. 1 bp is 0.01%.",
  turnover_annual_one_way: "How much of the book is replaced in a year. 100% means all of it once.",
  n_trials: "Every different set of settings tried in this strategy family, plus the ones you said you ran elsewhere.",
  hindsight_selected:
    "You picked these tickers knowing how they had done. No test can remove that advantage, so this mark stays.",
  offline_trials:
    "How many versions of this idea you tried outside Quant before making it. They count as trials, which makes the test stricter.",
  ramp: "Paper trading starts with 25% of the money and adds 25 points a month while the strategy stays within 2% of its shadow.",
  internal_cross: "One strategy buys what another sells, so Quant matches the two and sends no order to the broker.",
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
