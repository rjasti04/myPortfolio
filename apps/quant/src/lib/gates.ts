/**
 * Plain names for the checks behind a verdict, keyed by the names in
 * `server/quant_worker/engine/validation/gates.py`. The server's own name stays visible in
 * small print wherever one of these is shown, so a report can still be matched to the docs.
 */

import { humanize } from "./format";

interface GateWords {
  label: string;
  why: string;
}

const GATES: Record<string, GateWords> = {
  dsr: {
    label: "Better than luck, counting every trial",
    why: "Deflated Sharpe: how likely the result beats the best you would find by chance after this many tries.",
  },
  pbo: {
    label: "Best settings were not a fluke",
    why: "Probability of backtest overfitting: how often the best settings in one half of the data lose in the other.",
  },
  bootstrap_sharpe: {
    label: "Holds up when history is reshuffled",
    why: "The Sharpe ratio in the worst 5% of reshuffled histories has to stay above zero.",
  },
  break_even_costs: {
    label: "Costs could rise and it still makes money",
    why: "How many times the modelled trading costs could grow before the profit is gone.",
  },
  execution_lag: {
    label: "Still works when trades are a day late",
    why: "The Sharpe ratio with one more day of delay, as a share of the normal one.",
  },
  double_costs: {
    label: "Still works at twice the costs",
    why: "The Sharpe ratio with trading costs doubled.",
  },
  leave_one_out: {
    label: "Does not lean on one holding",
    why: "The lowest Sharpe ratio after taking out each holding, and each asset class, in turn.",
  },
  subsamples: {
    label: "Works in most periods",
    why: "The share of shorter periods in which it made money.",
  },
  walk_forward: {
    label: "Works on data it had not seen",
    why: "The share of walk-forward periods that were positive after the settings were fixed.",
  },
  factor_alpha_t: {
    label: "Earns more than known factors explain",
    why: "How sure we can be that the return left after known factors is above zero.",
  },
  ic_t: {
    label: "Its ranking predicts returns",
    why: "How sure we can be that higher-ranked stocks really do better.",
  },
  average_exposure: {
    label: "Beats simply holding its average mix",
    why: "Compares it with holding the same average positions all the time.",
  },
  placebos: {
    label: "Beats random signals",
    why: "Has to do better than most strategies fed with random signals.",
  },
  max_drawdown: {
    label: "Worst fall stays inside your limit",
    why: "Compares its deepest fall with the limit you wrote down before the test.",
  },
  plateau_one_at_a_time: {
    label: "Works when one setting moves",
    why: "Each setting is moved a little on its own. The result has to hold up.",
  },
  plateau_heatmaps: {
    label: "Works when two settings move",
    why: "Settings are moved in pairs. Most combinations have to hold up.",
  },
  plateau_joint: {
    label: "Works when every setting moves",
    why: "All settings are moved together at random. Most combinations have to hold up.",
  },
};

const THRESHOLDS: Record<string, string> = {
  dsr_min: "Lowest chance it is better than luck",
  pbo_max: "Highest chance the best settings were a fluke",
  bootstrap_sharpe_lower_min: "Lowest Sharpe when history is reshuffled",
  break_even_multiple_min: "Fewest times costs can grow",
  lag2_ratio_min: "Smallest share of Sharpe left a day late",
  sharpe_at_2x_costs_min: "Lowest Sharpe at twice the costs",
  leave_one_out_min_sharpe: "Lowest Sharpe without one holding",
  subsample_positive_share_min: "Smallest share of good periods",
  walkforward_positive_share_min: "Smallest share of good unseen periods",
  factor_alpha_t_min: "Lowest t-stat beyond known factors",
  ic_t_min: "Lowest t-stat for its ranking",
  placebo_percentile_min: "Lowest rank against random signals",
  max_drawdown_limit: "Deepest fall allowed",
  plateau_r10_min: "Smallest share of Sharpe left, 10% moves",
  plateau_r20_min: "Smallest share of Sharpe left, 20% moves",
  plateau_max_step: "Largest jump between neighbouring settings",
  heatmap_cell_r_min: "Smallest share of Sharpe left, per pair",
  heatmap_share_min: "Smallest share of good pairs",
  joint_positive_share_min: "Smallest share of good random mixes",
  joint_median_r_min: "Smallest middle share, random mixes",
};

export function gateLabel(name: string): string {
  return GATES[name]?.label ?? THRESHOLDS[name] ?? humanize(name);
}

export function gateWhy(name: string): string | undefined {
  return GATES[name]?.why;
}
