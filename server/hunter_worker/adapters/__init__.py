"""The adapter registry: one module per form vendor (R64, R66).

The vendors are exactly `executors.FORM_VENDORS` plus the portal vendors of
`executors.PORTAL_HOST_SUFFIXES` (`portal_vendors.APPLYING`, R73, R92) - the API schedules a job only
for those, and the worker cannot grow a vendor the API would not schedule for
(`test_hunter_worker_isolation.py` holds the two equal). Each
vendor module exposes `ADAPTER`, an `Adapter` instance; a module not written
yet means no adapter, and the job goes back to the user as
`adapter_not_available`. Imports are lazy so a broken vendor module stops
only that vendor's jobs.
"""

import importlib
from typing import Optional

from server.hunter_worker.adapters.base import Adapter

ADAPTER_MODULES: dict[str, str] = {
    "greenhouse": "server.hunter_worker.adapters.greenhouse",
    "lever": "server.hunter_worker.adapters.lever",
    "ashby": "server.hunter_worker.adapters.ashby",
    "workday": "server.hunter_worker.adapters.workday",
    "icims": "server.hunter_worker.adapters.icims",
    "successfactors": "server.hunter_worker.adapters.successfactors",
    "taleo": "server.hunter_worker.adapters.taleo",
    "oracle": "server.hunter_worker.adapters.oracle",
}


def adapter_for(vendor: Optional[str]) -> Optional[Adapter]:
    module_name = ADAPTER_MODULES.get(vendor or "")
    if module_name is None:
        return None
    try:
        module = importlib.import_module(module_name)
    except ModuleNotFoundError as exc:
        if exc.name == module_name:
            return None
        raise
    adapter = getattr(module, "ADAPTER", None)
    return adapter if isinstance(adapter, Adapter) else None
