"""The Quant worker's broker seam (ADR-035, PR 4 contract Q1-Q2): paper trading only.

- `base`: the value types, the `Broker` protocol, the error hierarchy and
  `BrokerHost`, whose only member is Alpaca's paper host. Standard library only.
- `alpaca`: `AlpacaPaperBroker`, the one client that talks to a real broker.
  It accepts a `BrokerHost` member and nothing else, so the live host cannot
  be reached by passing a string.
- `fake`: `FakeBroker`, the in-memory double the cycle and fault tests drive.
- `factory`: `make_broker` (None unless paper trading is armed and both keys
  are set), `DryRunBroker` and `needs_broker`.
- `assets`: `refresh_alpaca_flags`, which copies Alpaca's tradable and
  fractionable flags onto `quant.instruments`.

This package imports nothing on its own: callers import the module they need,
so loading the seam never builds an HTTP client.
"""
