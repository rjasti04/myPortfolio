"""Monitoring: A7's kill-criteria statistics (intent A7; R41).

`kill.py` is pure - it computes the bootstrap envelope, the CUSUM, the
mechanism statistic's Newey-West t and the implementation statistics, and
maps them to A7's tiers and actions. Writing `kill_stats` rows and acting on
a decision (pause, halve, stop) is PR 4's monitoring job (R74).
"""
