"""The statistics of a resume experiment (R107). Pure, and `math` only.

Each variant's response rate is `responded / submitted` with a Wilson 95%
interval for display. The variant with the highest rate (the first listed on a
tie) is compared with every other variant by a two-sided, pooled two-proportion
z-test; each p-value is Bonferroni-adjusted by `k - 1` comparisons and capped
at 1. The experiment's `p_value` is the largest of those adjusted values - the
weakest comparison - so `leader` means the best variant beat every other one.

The verdict:

- `collecting` while any variant has fewer than `min_per_variant` submitted;
- `leader` (naming the variant) when the experiment's adjusted p-value is
  below `ALPHA`;
- `no_clear_winner` otherwise.
"""

import math
from dataclasses import dataclass
from typing import Optional, Sequence

# The two-sided 95% normal quantile.
Z95 = 1.959963984540054
ALPHA = 0.05

COLLECTING = "collecting"
LEADER = "leader"
NO_CLEAR_WINNER = "no_clear_winner"


@dataclass(frozen=True)
class VariantCounts:
    key: str
    assigned: int
    submitted: int
    responded: int


@dataclass(frozen=True)
class VariantStats:
    key: str
    assigned: int
    submitted: int
    responded: int
    response_rate: float
    ci_low: float
    ci_high: float
    # Adjusted p-value against the best variant; None for the best variant itself.
    p_value: Optional[float]


@dataclass(frozen=True)
class Results:
    variants: list[VariantStats]
    verdict: str
    leader: Optional[str]
    p_value: Optional[float]


def rate(successes: int, trials: int) -> float:
    return successes / trials if trials else 0.0


def wilson_interval(successes: int, trials: int, z: float = Z95) -> tuple[float, float]:
    """The Wilson score interval. With no trials nothing is known: (0, 1)."""
    if trials <= 0:
        return 0.0, 1.0
    p = successes / trials
    z2 = z * z
    denominator = 1 + z2 / trials
    centre = (p + z2 / (2 * trials)) / denominator
    half = z * math.sqrt(p * (1 - p) / trials + z2 / (4 * trials * trials)) / denominator
    return max(0.0, centre - half), min(1.0, centre + half)


def two_proportion_p(x1: int, n1: int, x2: int, n2: int) -> float:
    """Two-sided p-value of the pooled two-proportion z-test. 1.0 when either
    side is empty or the pooled rate is 0 or 1 (no variance, no evidence)."""
    if n1 <= 0 or n2 <= 0:
        return 1.0
    pooled = (x1 + x2) / (n1 + n2)
    variance = pooled * (1 - pooled) * (1 / n1 + 1 / n2)
    if variance <= 0:
        return 1.0
    z = (x1 / n1 - x2 / n2) / math.sqrt(variance)
    return math.erfc(abs(z) / math.sqrt(2))


def bonferroni(p_value: float, comparisons: int) -> float:
    return min(1.0, p_value * max(1, comparisons))


def results(counts: Sequence[VariantCounts], min_per_variant: int) -> Results:
    """Per-variant rates and intervals, the p-values against the best variant
    and the verdict. `counts` is in the order the user listed the variants."""
    if not counts:
        return Results(variants=[], verdict=COLLECTING, leader=None, p_value=None)
    # max() keeps the first on a tie, so the listed order breaks ties.
    best = max(counts, key=lambda c: rate(c.responded, c.submitted))
    comparisons = len(counts) - 1
    stats: list[VariantStats] = []
    adjusted: list[float] = []
    for c in counts:
        low, high = wilson_interval(c.responded, c.submitted)
        p_value = None
        if c is not best:
            p_value = bonferroni(two_proportion_p(best.responded, best.submitted, c.responded, c.submitted), comparisons)
            adjusted.append(p_value)
        stats.append(
            VariantStats(
                key=c.key, assigned=c.assigned, submitted=c.submitted, responded=c.responded,
                response_rate=rate(c.responded, c.submitted), ci_low=low, ci_high=high, p_value=p_value,
            )
        )
    p_value = max(adjusted) if adjusted else None
    if any(c.submitted < min_per_variant for c in counts):
        verdict = COLLECTING
    elif p_value is not None and p_value < ALPHA:
        verdict = LEADER
    else:
        verdict = NO_CLEAR_WINNER
    return Results(variants=stats, verdict=verdict, leader=best.key if verdict == LEADER else None, p_value=p_value)
