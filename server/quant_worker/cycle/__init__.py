"""The daily trading cycle (intent §11, Appendix C3; PR 4 contract Q4-Q9, Q13).

One entry point, `runner.run_cycle_job`, runs the nine steps of §11 for one
`kind` of cycle on one session (`STEPS`, R58). The modules split the work:

- `context.py`: what a cycle reads (running deployments, their active version,
  limits, thresholds, budgets, funding, the kill switch, the latest snapshot,
  the paper sub-ledgers) and the few writes that change a deployment or the
  kill switch - each one inside the `quant_worker` grants (R2);
- `market.py`: the panel and corporate-action seams over the lake, and the
  per-symbol facts the risk layer needs from the panel;
- `targets.py`: the template's targets on a signal day, mirroring the
  simulator's `_Book._signal`;
- `risk_layer.py`: §9/§10 scaling, the guards and the deployment dollar layer,
  turning targets into per-deployment share intents (A0);
- `orders.py`: Q5's ids, sizing, collar and tick rounding, and the A0 priority;
- `execution.py`: journal-before-submit, unknown outcomes (Q6), the open-order
  check (CB4), the kill switch's effects (R66) and the broker-error breaker (CB7);
- `ledger.py`: fill allocation, internal crosses and the sub-ledger arithmetic (Q7);
- `reconcile.py`: corporate actions, then quantity, open orders and cash (Q8);
- `nav.py`: daily NAVs, the shadow re-run, close-based stops and triggers (Q4);
- `events.py`: `events`, `risk_events` and the JSON helpers.

Paper fills never reach `engine/costs.py` (R75): the only use of it here is
`nav.fill_stats`, which *reads* the cost model's estimate for the session's
trades (`detail.model_costs`, for step 19a's monitor) and writes nothing back.
"""
