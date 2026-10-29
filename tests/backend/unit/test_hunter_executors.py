"""R64: which applications the browser worker may submit, by exact host.

The adapter-registry half: `server/hunter_worker/adapters/` registers exactly
these hosts, each under the vendor the table names.
"""

import pytest

from server.hunter_worker import adapters
from server.services.hunter import executors
from server.services.hunter.executors import FORM_BOT, PORTAL_BOT, executor_for

R64_FORM_HOSTS = {
    "boards.greenhouse.io": "greenhouse",
    "job-boards.greenhouse.io": "greenhouse",
    "job-boards.eu.greenhouse.io": "greenhouse",
    "boards.eu.greenhouse.io": "greenhouse",
    "jobs.lever.co": "lever",
    "jobs.eu.lever.co": "lever",
    "jobs.ashbyhq.com": "ashby",
}


def test_the_host_table_is_r64():
    assert executors.FORM_HOSTS == R64_FORM_HOSTS


@pytest.mark.parametrize("host, vendor", sorted(R64_FORM_HOSTS.items()))
def test_a_vendor_form_is_a_form_bot_job(host, vendor):
    assert executor_for(vendor, f"https://{host}/acme/jobs/123") == FORM_BOT
    assert executor_for(vendor, f"https://{host.upper()}/acme/jobs/123") == FORM_BOT


@pytest.mark.parametrize("url", [
    "https://boards.greenhouse.io/embed/job_app?for=acme&token=4012345",
    "https://boards.eu.greenhouse.io/embed/job_app?for=acme&token=4012345",
])
def test_the_greenhouse_embed_form_is_a_form_bot_job(url):
    """`board_registry.vendor_apply_url`'s Greenhouse form (spec 2026-10-28, R15)."""
    assert executor_for("greenhouse", url) == FORM_BOT


@pytest.mark.parametrize("target, url", [
    # An employer page embedding a vendor form is not the vendor's page.
    ("greenhouse", "https://careers.acme.com/jobs/123?gh_jid=123"),
    ("lever", "https://acme.com/careers/lever-embed"),
    # Lookalikes and sub/superdomains are not exact hosts.
    ("greenhouse", "https://boards.greenhouse.io.evil.example/acme/jobs/1"),
    ("greenhouse", "https://evilboards.greenhouse.io/acme/jobs/1"),
    ("lever", "https://lever.co/acme/1"),
    ("ashby", "https://ashbyhq.com/acme/1"),
    # Not https, a port, or credentials in the URL.
    ("greenhouse", "http://boards.greenhouse.io/acme/jobs/1"),
    ("greenhouse", "https://boards.greenhouse.io:8443/acme/jobs/1"),
    ("greenhouse", "https://user:pw@boards.greenhouse.io/acme/jobs/1"),
    # The target and the host must agree.
    ("lever", "https://boards.greenhouse.io/acme/jobs/1"),
    ("other", "https://jobs.ashbyhq.com/acme/1"),
    # No executor for these at all.
    ("linkedin", "https://www.linkedin.com/jobs/view/123"),
    ("indeed", "https://www.indeed.com/viewjob?jk=abc"),
    ("greenhouse", None),
    ("greenhouse", ""),
    ("greenhouse", "not a url"),
])
def test_everything_else_has_no_executor(target, url):
    assert executor_for(target, url) is None
    assert executor_for(target, url, portal_automation=True) is None


def test_workday_needs_portal_automation():
    url = "https://acme.wd5.myworkdayjobs.com/External/job/Remote/Engineer_R123"
    assert executor_for("workday", url) is None
    assert executor_for("workday", url, portal_automation=True) == PORTAL_BOT
    assert executor_for("workday", "https://wd3.myworkdaysite.com/recruiting/acme/External", portal_automation=True) == PORTAL_BOT
    assert executor_for("workday", "https://myworkdayjobs.com/x", portal_automation=True) is None
    assert executor_for("workday", "https://acme.com/workday", portal_automation=True) is None
    assert executor_for("greenhouse", url, portal_automation=True) is None


def test_vendors_cover_the_three_form_adapters():
    assert executors.FORM_VENDORS == {"greenhouse", "lever", "ashby"}


def test_the_adapter_registry_registers_exactly_these_hosts():
    registered: dict[str, str] = {}
    for vendor in executors.FORM_VENDORS:
        adapter = adapters.adapter_for(vendor)
        assert adapter is not None and adapter.vendor == vendor
        for host in adapter.apply_hosts:
            assert host not in registered, host
            registered[host] = vendor
        # The guard's set covers the apply hosts; anything else it allows is
        # an asset or captcha host the vendor declared, never another vendor's.
        assert adapter.apply_hosts <= adapter.hosts
        assert not (adapter.hosts - adapter.apply_hosts) & set(executors.FORM_HOSTS)
    assert registered == executors.FORM_HOSTS == R64_FORM_HOSTS


def test_the_portal_adapter_allows_one_tenant_at_a_time():
    # Workday's adapter is registered beside the form vendors (R73), but its
    # guard set is the job's own tenant plus the declared asset hosts, never
    # every tenant and never a form vendor's host (R65).
    adapter = adapters.adapter_for("workday")
    assert adapter is not None and adapter.vendor == "workday"
    assert {"*" + suffix for suffix in executors.PORTAL_HOST_SUFFIXES["workday"]} <= set(adapter.hosts)
    url = "https://acme.wd5.myworkdayjobs.com/en-US/External/job/Austin-TX/Engineer_R-1"
    allowed = adapter.hosts_for(url)
    assert "acme.wd5.myworkdayjobs.com" in allowed and not any(host.startswith("*.myworkdayjobs") for host in allowed)
    assert not allowed & set(executors.FORM_HOSTS)
    assert adapter.hosts_for("https://boards.greenhouse.io/acme/jobs/1") == frozenset()
    assert adapter.job_timeout_seconds == 600


PORTAL_URLS = {
    "icims": "https://careers-acme.icims.com/jobs/1234/engineer/job",
    "successfactors": "https://career4.successfactors.com/career?company=Acme&career_job_req_id=5",
    "taleo": "https://acme.taleo.net/careersection/2/jobdetail.ftl?job=9",
    "oracle": "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/12",
}


@pytest.mark.parametrize("vendor", sorted(PORTAL_URLS))
def test_a_phase_3_portal_needs_its_own_vendor_available(vendor):
    url = PORTAL_URLS[vendor]
    assert executors.portal_vendor(url) == vendor
    assert executor_for(vendor, url) is None
    # The Phase-2 keyword still means Workday only.
    assert executor_for(vendor, url, portal_automation=True) is None
    assert executor_for(vendor, url, portal_vendors=frozenset({"workday"})) is None
    assert executor_for(vendor, url, portal_vendors=frozenset({vendor})) == PORTAL_BOT
    # Target and host must agree.
    assert executor_for("other", url, portal_vendors=frozenset({vendor})) is None


def test_the_oracle_path_rule_decides():
    host_only = "https://eeho.fa.us2.oraclecloud.com/fscmUI/faces/Home"
    assert executors.portal_vendor(host_only) is None
    assert executor_for("oracle", host_only, portal_vendors=frozenset({"oracle"})) is None
    assert executors.portal_vendor("https://my.greenhouse.io/") is None


@pytest.mark.parametrize("url", [
    "https://objectstorage.us-ashburn-1.oraclecloud.com/p/Zx9PAR/n/x/b/y/o/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://objectstorage.us-ashburn-1.oraclecloud.com/p/Zx9PAR/n/x/b/y/o/x/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://eeho.fa.us2.oraclecloud.com/x/hcmUI/CandidateExperience/en/sites/CX_1/job/12",
])
def test_oracle_object_storage_and_a_late_marker_have_no_executor(url):
    # S38/F2: no `portal_bot` route, so the worker never types into such a page.
    assert executors.portal_vendor(url) is None
    for target in ("oracle", "other"):
        assert executor_for(target, url, portal_vendors=frozenset({"oracle"})) is None
