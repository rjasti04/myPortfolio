"""Monitoring: A7's kill-criteria statistics (intent A7; R41, R74).

`kill.py` is pure - it computes the bootstrap envelope, the CUSUM, the
mechanism statistic's Newey-West t and the implementation statistics, and
maps them to A7's tiers and actions. `job.py` is PR 4's monthly monitoring
job: it writes `kill_stats` rows and acts on a decision (pause, a halving
proposal, stop, review) and advances a paper deployment's ramp (R74).
"""
