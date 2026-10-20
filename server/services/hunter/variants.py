"""Resume experiments: which master a tailoring run uses, and how each one
does (R105-R107).

`applications._master_for` asks `pick_master` only when the request named no
master and the application's search has no `master_document_id`, and falls
back to the active master when it returns None - so the user's own choice and
a search's override always win over an experiment.

An application's variant is not stored separately: it is the `parent_id` of
the application's tailored document (the submitted one once there is one),
counted only while `applications.resume_experiment_id` names the experiment.
Tailoring always makes that document from the master it was given, so the
two cannot disagree, and a re-tailor from another master moves the
application with it.
"""

import hashlib
import uuid
from collections import Counter
from typing import Optional

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from server.models.hunter import HunterApplication, HunterDocument, HunterResumeExperiment, HunterSearch
from server.models.user import User
from server.schemas.hunter_insights import (
    ExperimentIn,
    ExperimentOut,
    ExperimentsOut,
    ExperimentStopIn,
    VariantResultOut,
)
from server.services.hunter import abstats
from server.services.hunter import documents as documents_service
from server.services.hunter.common import conflict, not_found, unprocessable, utcnow

MIN_VARIANTS, MAX_VARIANTS = 2, 3


async def active_experiment(db: AsyncSession, user_id) -> Optional[HunterResumeExperiment]:
    return await db.scalar(
        select(HunterResumeExperiment).where(
            HunterResumeExperiment.user_id == user_id, HunterResumeExperiment.status == "active"
        )
    )


def _variant_ids(experiment: HunterResumeExperiment) -> list[uuid.UUID]:
    return [uuid.UUID(str(value)) for value in experiment.variant_document_ids or []]


async def _assignments(db: AsyncSession, user_id, experiment_id) -> list:
    """`(application_id, variant_id, submitted, responded)` for every
    application carrying this experiment, the variant read from its document."""
    document = aliased(HunterDocument)
    responded = or_(
        HunterApplication.responded_at.is_not(None),
        HunterApplication.interviewing_at.is_not(None),
        HunterApplication.offer_at.is_not(None),
        HunterApplication.rejected_at.is_not(None),
    )
    return (
        await db.execute(
            select(
                HunterApplication.id,
                document.parent_id,
                HunterApplication.submitted_at.is_not(None),
                responded,
            )
            .join(
                document,
                (document.id == func.coalesce(HunterApplication.submitted_document_id, HunterApplication.document_id))
                & (document.user_id == user_id),
            )
            .where(HunterApplication.user_id == user_id, HunterApplication.resume_experiment_id == experiment_id)
        )
    ).all()


# --- assignment (R106) --------------------------------------------------------------


def tie_key(application_id, document_id) -> str:
    return hashlib.sha256(f"{application_id}:{document_id}".encode()).hexdigest()


async def pick_master(db: AsyncSession, user: User, application: HunterApplication) -> Optional[HunterDocument]:
    """The variant of the user's active experiment this application gets, or
    None to use the active master.

    In scope: an experiment over every search, or over the application's own.
    An application already in the experiment keeps its variant on a re-tailor;
    otherwise it gets the variant with the fewest applications so far, ties to
    the lowest `sha256(f"{application_id}:{document_id}")`. Sets (or, when no
    experiment applies, clears) `applications.resume_experiment_id`; the
    caller commits.
    """
    experiment = await active_experiment(db, user.id)
    if experiment is None or (experiment.search_id is not None and experiment.search_id != application.search_id):
        application.resume_experiment_id = None
        return None
    variants = {
        document.id: document
        for document in (
            await db.execute(
                select(HunterDocument).where(
                    HunterDocument.user_id == user.id,
                    HunterDocument.id.in_(_variant_ids(experiment)),
                    HunterDocument.kind == "master_resume",
                    HunterDocument.archived_at.is_(None),
                )
            )
        ).scalars()
    }
    if not variants:
        application.resume_experiment_id = None
        return None

    if application.resume_experiment_id == experiment.id and application.document_id is not None:
        current = await db.scalar(
            select(HunterDocument.parent_id).where(
                HunterDocument.id == application.document_id, HunterDocument.user_id == user.id
            )
        )
        if current in variants:
            return variants[current]

    counts = Counter(
        variant for app_id, variant, _, _ in await _assignments(db, user.id, experiment.id)
        if variant in variants and app_id != application.id
    )
    chosen = min(variants, key=lambda doc_id: (counts[doc_id], tie_key(application.id, doc_id)))
    application.resume_experiment_id = experiment.id
    return variants[chosen]


# --- results (R107) -----------------------------------------------------------------


async def results(db: AsyncSession, user_id, experiment: HunterResumeExperiment) -> abstats.Results:
    variant_ids = _variant_ids(experiment)
    tally = {doc_id: [0, 0, 0] for doc_id in variant_ids}
    for _, variant, submitted, responded in await _assignments(db, user_id, experiment.id):
        if variant not in tally:
            continue
        tally[variant][0] += 1
        if submitted:
            tally[variant][1] += 1
            # A response counts only for a submitted application, so a rate never exceeds 1.
            tally[variant][2] += bool(responded)
    return abstats.results(
        [abstats.VariantCounts(str(doc_id), *tally[doc_id]) for doc_id in variant_ids], experiment.min_per_variant
    )


async def _labels(db: AsyncSession, user_id, ids) -> dict[str, str]:
    return {
        str(doc_id): (label.strip() if label and label.strip() else filename)
        for doc_id, label, filename in (
            await db.execute(
                select(HunterDocument.id, HunterDocument.label, HunterDocument.filename).where(
                    HunterDocument.user_id == user_id, HunterDocument.id.in_(ids)
                )
            )
        ).all()
    }


def _round(value: Optional[float]) -> Optional[float]:
    return None if value is None else round(value, 4)


async def to_out(db: AsyncSession, user_id, experiment: HunterResumeExperiment) -> ExperimentOut:
    outcome = await results(db, user_id, experiment)
    labels = await _labels(db, user_id, _variant_ids(experiment))
    return ExperimentOut(
        id=experiment.id,
        name=experiment.name,
        status=experiment.status,
        search_id=experiment.search_id,
        min_per_variant=experiment.min_per_variant,
        started_at=experiment.started_at,
        stopped_at=experiment.stopped_at,
        winner_document_id=experiment.winner_document_id,
        verdict=outcome.verdict,
        leader_document_id=outcome.leader,
        p_value=_round(outcome.p_value),
        variants=[
            VariantResultOut(
                document_id=row.key,
                label=labels.get(row.key) or "Deleted resume",
                assigned=row.assigned,
                submitted=row.submitted,
                responded=row.responded,
                response_rate=_round(row.response_rate),
                ci_low=_round(row.ci_low),
                ci_high=_round(row.ci_high),
                p_value=_round(row.p_value),
            )
            for row in outcome.variants
        ],
        created_at=experiment.created_at,
    )


# --- the experiment itself (R105) ---------------------------------------------------


async def _owned(db: AsyncSession, user_id, experiment_id) -> HunterResumeExperiment:
    experiment = await db.scalar(
        select(HunterResumeExperiment).where(
            HunterResumeExperiment.id == experiment_id, HunterResumeExperiment.user_id == user_id
        )
    )
    if experiment is None:
        raise not_found()
    return experiment


async def list_experiments(db: AsyncSession, user: User) -> ExperimentsOut:
    rows = (
        await db.execute(
            select(HunterResumeExperiment)
            .where(HunterResumeExperiment.user_id == user.id)
            .order_by(HunterResumeExperiment.started_at.desc(), HunterResumeExperiment.id)
        )
    ).scalars().all()
    return ExperimentsOut(items=[await to_out(db, user.id, row) for row in rows])


async def get_experiment(db: AsyncSession, user: User, experiment_id) -> ExperimentOut:
    return await to_out(db, user.id, await _owned(db, user.id, experiment_id))


async def create(db: AsyncSession, user: User, data: ExperimentIn) -> ExperimentOut:
    """409 `experiment_active` while one runs; 422 `invalid_variant` unless the
    variants are two or three distinct, owned, unarchived masters; 404 for a
    search that is not the user's."""
    if await active_experiment(db, user.id) is not None:
        raise conflict("experiment_active")
    ids = list(data.variant_document_ids)
    if not MIN_VARIANTS <= len(ids) <= MAX_VARIANTS or len(set(ids)) != len(ids):
        raise unprocessable("invalid_variant")
    found = set(
        (
            await db.execute(
                select(HunterDocument.id).where(
                    HunterDocument.user_id == user.id,
                    HunterDocument.id.in_(ids),
                    HunterDocument.kind == "master_resume",
                    HunterDocument.archived_at.is_(None),
                )
            )
        ).scalars()
    )
    if found != set(ids):
        raise unprocessable("invalid_variant")
    if data.search_id is not None:
        owned_search = await db.scalar(
            select(HunterSearch.id).where(HunterSearch.id == data.search_id, HunterSearch.user_id == user.id)
        )
        if owned_search is None:
            raise not_found()
    experiment = HunterResumeExperiment(
        id=uuid.uuid4(),
        user_id=user.id,
        name=data.name,
        variant_document_ids=[str(doc_id) for doc_id in ids],
        search_id=data.search_id,
        status="active",
        min_per_variant=data.min_per_variant,
        started_at=utcnow(),
    )
    db.add(experiment)
    try:
        await db.commit()
    except IntegrityError:
        # A concurrent create won the partial unique index.
        await db.rollback()
        raise conflict("experiment_active") from None
    await db.refresh(experiment)
    return await to_out(db, user.id, experiment)


async def stop(db: AsyncSession, user: User, experiment_id, data: ExperimentStopIn) -> ExperimentOut:
    """Stop a running experiment. Adopting needs verdict `leader` (else 409
    `no_winner`) and makes the leader the active master through
    `documents.activate`, in the same transaction as the stop."""
    experiment = await _owned(db, user.id, experiment_id)
    if experiment.status != "active":
        raise conflict("invalid_transition")
    outcome = await results(db, user.id, experiment)
    if data.adopt_winner and outcome.verdict != abstats.LEADER:
        raise conflict("no_winner")
    experiment.status = "stopped"
    experiment.stopped_at = utcnow()
    if data.adopt_winner:
        experiment.winner_document_id = uuid.UUID(outcome.leader)
        # Commits the stop with the swap; refuses an archived leader (409).
        await documents_service.activate(db, user, experiment.winner_document_id)
    else:
        await db.commit()
    await db.refresh(experiment)
    return await to_out(db, user.id, experiment)
