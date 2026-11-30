"""Quant's API services (ADR-035, spec "PR 3 contract"): the admin's deployments,
tickers, limits, research jobs and monitoring reads.

What these modules may import from the worker package is fixed (R4): only
`server.quant_worker.catalog.{base,params,registry,preregistration}` and
`server.quant_worker.alloc.policy`, all standard library and Pydantic - the API
never loads NumPy, Polars or DuckDB. Every write commits one `audit_events`
row (`quant.<action>`, ids only) with the change.
"""
