"""The adapter contract (R66) and the outcomes a run ends in.

An adapter drives one vendor's employer-hosted form. It declares `hosts` -
the vendor's own plus every script, asset and captcha host its form loads -
and the browser guard refuses everything else (R65). A run, in order: open
the apply URL; detect a closed posting (`Manual('posting_closed')`) and a
visible CAPTCHA (`Manual('captcha_present')`, never solved and never waited
out); enumerate the fields; `ctx.profile_fields()` and `ctx.resolve_fields()`;
any required `missing` or `consent_unseen` field ends the run as `NeedsInput`
**before a keystroke**; fill, uploading `ctx.document()` (its sha256 already
checked against the locked row); `await ctx.prepare_click()`; click; and
watch for the confirmation (R67).

`prepare_click` is the only way to the click: it runs the broker's
`pre_click`, then journals the click in a committed transaction, and raises
`StopJob` when the package changed, the lease is lost, or less than 20 s of
it remain. An adapter never writes to the database and never sees a lease
token.
"""

from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, ClassVar, Optional, Union


@dataclass(frozen=True)
class Submitted:
    """A positive confirmation. `proof` carries only R68's keys."""

    proof: dict[str, Any]


@dataclass(frozen=True)
class NeedsInput:
    """Required questions the approved plan does not answer:
    `[{label, key?, type?, required, options?}]`."""

    questions: list[dict[str, Any]]


@dataclass(frozen=True)
class Manual:
    """The user finishes it: `awaiting_submission (reason)`."""

    reason: str


@dataclass(frozen=True)
class Retry:
    """Transient: back to `scheduled`, unless the click already happened."""

    reason: str


@dataclass(frozen=True)
class Uncertain:
    """A submit request went out but no confirmation came: `submit_uncertain`."""

    reason: str = "confirmation_missing"


Outcome = Union[Submitted, NeedsInput, Manual, Retry, Uncertain]

PROOF_KEYS = frozenset({
    "method", "adapter", "final_url_host", "final_url_path", "confirmation_sha256", "clicked_at",
    "resume_sha256", "form_schema_sha256", "answers_count",
})


class StopJob(Exception):
    """The job must stop now: a lost lease, a broker stop code, a changed
    package, or too little lease left to click. Never caught by an adapter."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


@dataclass
class RunContext:
    """What the runner hands an adapter for one job."""

    apply_url: str
    page: Any
    browser_job: Any
    vendor: str
    profile_fields: Callable[[], Awaitable[dict[str, Any]]]
    resolve_fields: Callable[[list[dict]], Awaitable[list[dict]]]
    document: Callable[[], Awaitable[Any]]
    prepare_click: Callable[[], Awaitable[None]]
    mail_code: Callable[..., Awaitable[dict]]
    posting: Optional[dict[str, Any]] = None
    code_wait_seconds: int = 240
    log: Any = None
    extra: dict[str, Any] = field(default_factory=dict)
    # Workday (R72, R73), set only for a portal job. `portal_credentials(purpose,
    # origin)` spends the account's one login attempt, so whoever calls it reports
    # the outcome through `portal_login_result(ok)` on every path; `record_job_ref`
    # writes the requisition id to the application (`portal_job_ref`); and
    # `consent_sha256` is the set of reviewed consent texts the worker may tick.
    portal_credentials: Optional[Callable[[str, str], Awaitable[dict]]] = None
    portal_login_result: Optional[Callable[[bool], Awaitable[Any]]] = None
    record_job_ref: Optional[Callable[[str], Awaitable[Any]]] = None
    consent_sha256: frozenset = frozenset()


class Adapter:
    """One vendor's form driver. Subclasses set `vendor` and `hosts`."""

    vendor: ClassVar[str] = ""
    hosts: ClassVar[frozenset[str]] = frozenset()
    # R65: 240 s per job (600 s for Workday, whose adapter overrides it).
    job_timeout_seconds: ClassVar[float] = 240.0

    async def run(self, ctx: RunContext) -> Outcome:  # pragma: no cover - the contract
        raise NotImplementedError
