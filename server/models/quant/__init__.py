"""The `quant` schema's 28 tables (ADR-035, intent §13).

Imported by `server/models/__init__.py` for the same load-bearing reason every
model is: alembic only sees tables whose modules have been imported.
"""

from server.models.quant.deployment import (
    QuantCapitalMovement,
    QuantControls,
    QuantDeployment,
    QuantDeploymentLimits,
    QuantDeploymentRisk,
    QuantDeploymentVersion,
    QuantGlobalLimits,
    QuantPortfolioRiskLimit,
    QuantRiskBudget,
)
from server.models.quant.research import (
    QuantBacktestRun,
    QuantDataSnapshot,
    QuantEvent,
    QuantHoldoutRun,
    QuantInstrument,
    QuantJob,
    QuantKillStat,
    QuantWorkerHeartbeat,
)
from server.models.quant.trading import (
    QuantAccountNavDaily,
    QuantAlert,
    QuantDeploymentNavDaily,
    QuantFill,
    QuantFillAllocation,
    QuantOrder,
    QuantOrderAllocation,
    QuantPositionRiskState,
    QuantRiskEvent,
    QuantTargetPortfolio,
    QuantVirtualPosition,
)

QUANT_MODELS = (
    QuantDeployment,
    QuantDeploymentVersion,
    QuantDeploymentLimits,
    QuantDeploymentRisk,
    QuantGlobalLimits,
    QuantPortfolioRiskLimit,
    QuantRiskBudget,
    QuantControls,
    QuantJob,
    QuantDataSnapshot,
    QuantInstrument,
    QuantBacktestRun,
    QuantHoldoutRun,
    QuantTargetPortfolio,
    QuantOrder,
    QuantOrderAllocation,
    QuantFill,
    QuantFillAllocation,
    QuantVirtualPosition,
    QuantPositionRiskState,
    QuantCapitalMovement,
    QuantRiskEvent,
    QuantAlert,
    QuantKillStat,
    QuantDeploymentNavDaily,
    QuantAccountNavDaily,
    QuantWorkerHeartbeat,
    QuantEvent,
)

__all__ = [model.__name__ for model in QUANT_MODELS] + ["QUANT_MODELS"]
