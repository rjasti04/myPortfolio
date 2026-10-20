"""The portal vendor registry (R92), its keys (R93) and its consent versions (R94)."""

import ast
import hashlib
import sys
from pathlib import Path

import pytest

from server.services.hunter import executors, portal_gate, portal_vendors
from server.services.hunter.portal_vendors import VENDORS, current_version, vendor_for_host, vendor_for_url
from server.services.hunter.vault import portal_identity

WORKDAY_PHASE_2_VERSION = "2026-10-07." + hashlib.sha256(
    portal_gate.PORTAL_CONSENT_TEXT.encode("utf-8")
).hexdigest()[:8]


def test_the_registry_is_standard_library_only():
    tree = ast.parse(Path(portal_vendors.__file__).read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            names = [node.module or ""]
        else:
            continue
        for name in names:
            assert name.split(".")[0] in sys.stdlib_module_names, name


def test_every_entry_has_the_r92_fields():
    assert set(VENDORS) == {"workday", "icims", "successfactors", "taleo", "oracle", "mygreenhouse"}
    assert portal_vendors.APPLYING == ("workday", "icims", "successfactors", "taleo", "oracle")
    for name, vendor in VENDORS.items():
        assert vendor.name == name and vendor.label and vendor.consent_text
        assert vendor.auth in ("password", "email_code")
        assert vendor.sender_domains and all(domain.count(".") == 1 for domain in vendor.sender_domains)
        if vendor.applies:
            assert vendor.host_suffixes
    by = {name: (v.auth, v.applies, v.creates_accounts, v.verify_by_mail) for name, v in VENDORS.items()}
    assert by == {
        "workday": ("password", True, True, True),
        "icims": ("password", True, True, False),
        "successfactors": ("password", True, True, True),
        "taleo": ("password", True, True, False),
        "oracle": ("email_code", True, False, False),
        "mygreenhouse": ("email_code", False, False, False),
    }


def test_workday_keeps_its_phase_2_consent_and_domains():
    workday = VENDORS["workday"]
    assert workday.consent_text is portal_gate.PORTAL_CONSENT_TEXT
    assert current_version("workday") == portal_gate.CURRENT_PORTAL_CONSENT_VERSION == WORKDAY_PHASE_2_VERSION
    assert workday.host_suffixes == (".myworkdayjobs.com", ".myworkdaysite.com")
    assert workday.sender_domains == ("myworkday.com", "workday.com", "myworkdayjobs.com")


def test_each_vendor_consents_to_its_own_text():
    versions = {current_version(name) for name in VENDORS}
    assert len(versions) == len(VENDORS)
    for name, vendor in VENDORS.items():
        assert len(current_version(name)) <= 32
        text = vendor.consent_text
        for phrase in ("experimental", "terms", "Vault", "never retries", "30 days"):
            assert phrase in text, (name, phrase)
        assert "does not solve CAPTCHAs" in text, name


@pytest.mark.parametrize("url, vendor", [
    ("https://acme.wd5.myworkdayjobs.com/en-US/External/job/X_R1", "workday"),
    ("https://wd3.myworkdaysite.com/recruiting/acme/External", "workday"),
    ("https://careers-acme.icims.com/jobs/1234/engineer/job", "icims"),
    ("https://CAREERS-ACME.ICIMS.COM/jobs/1234/engineer/job", "icims"),
    ("https://career4.successfactors.com/career?company=Acme&career_job_req_id=1", "successfactors"),
    ("https://career2.sapsf.eu/career?company=Acme", "successfactors"),
    ("https://career.successfactors.com/career?company=Acme", "successfactors"),
    ("https://acme.taleo.net/careersection/2/jobdetail.ftl?job=1", "taleo"),
    ("https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/12", "oracle"),
    ("https://fa-eqfz-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/12", "oracle"),
    ("https://EEHO.FA.US2.ORACLECLOUD.COM./hcmUI/CandidateExperience/en/sites/CX_1/job/12", "oracle"),
    ("https://my.greenhouse.io/users/sign_in", "mygreenhouse"),
])
def test_host_rules(url, vendor):
    assert vendor_for_url(url) == vendor


@pytest.mark.parametrize("url", [
    "https://www.icims.com/jobs/1/x",
    "https://developer.icims.com/jobs/1/x",
    "https://cdn.icims.com/x",
    "https://a.b.icims.com/jobs/1/x",
    "https://icims.com/jobs/1/x",
    "https://evil.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://eeho.fa.us2.oraclecloud.com/fscmUI/faces/Home",
    "https://oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    # S38/F2: Oracle Cloud hosts that are not a Recruiting Cloud tenant -
    # Object Storage serves anyone's HTML, marker in the path or not.
    "https://objectstorage.us-ashburn-1.oraclecloud.com/p/Zx9PAR/n/x/b/y/o/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://objectstorage.us-ashburn-1.oraclecloud.com/p/Zx9PAR/n/x/b/y/o/x/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://objectstorage.us-ashburn-1.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://objectstorage.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://eeho.fa.oci.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://eeho.oci.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://a.b.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://eeho.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://-eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://eeho.fa.us2.oraclecloud.com.evil.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    # The marker must start the path.
    "https://eeho.fa.us2.oraclecloud.com/x/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://eeho.fa.us2.oraclecloud.com/fscmUI/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://ada@eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "https://eeho.fa.us2.oraclecloud.com:8443/hcmUI/CandidateExperience/en/sites/CX/job/1",
    "http://careers-acme.icims.com/jobs/1/x",
    "https://ada@careers-acme.icims.com/jobs/1/x",
    "https://careers-acme.icims.com:8443/jobs/1/x",
    "https://jobs.successfactors.com/career?company=Acme",
    "https://career4.successfactors.org/career",
    "https://taleo.net/careersection/2/jobdetail.ftl?job=1",
    "https://www.taleo.net/x",
    "https://myworkdayjobs.com/x",
    "https://boards.greenhouse.io/acme/jobs/1",
    "https://evil-my.greenhouse.io.evil.com/",
    None,
    "",
])
def test_rejections(url):
    assert vendor_for_url(url) is None


def test_the_host_helper_takes_the_path_for_oracle():
    host = "eeho.fa.us2.oraclecloud.com"
    assert vendor_for_host(host) is None
    assert vendor_for_host(host, "/hcmUI/CandidateExperience/en/sites/CX/job/1") == "oracle"
    assert vendor_for_host("ACME.taleo.net.") == "taleo"


def test_executors_are_derived_from_the_registry():
    assert set(executors.PORTAL_HOST_SUFFIXES) == set(portal_vendors.APPLYING)
    assert executors.portal_vendor("https://my.greenhouse.io/") is None
    assert executors.portal_vendor("https://careers-acme.icims.com/jobs/1/x") == "icims"


@pytest.mark.parametrize("vendor, url, key, tenant_id, site", [
    ("workday", "https://acme.wd5.myworkdayjobs.com/en-US/External/job/X_R1",
     "workday:acme.wd5.myworkdayjobs.com:external", "acme", "External"),
    ("icims", "https://careers-acme.icims.com/jobs/1234/engineer/job",
     "icims:careers-acme.icims.com:", "careers-acme", ""),
    ("taleo", "https://acme.taleo.net/careersection/Ext/jobdetail.ftl?job=9",
     "taleo:acme.taleo.net:ext", "acme", "Ext"),
    ("successfactors", "https://career4.successfactors.com/career?company=AcmeP&career_job_req_id=5",
     "successfactors:career4.successfactors.com:acmep", "acmep", "AcmeP"),
    ("oracle", "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/12",
     "oracle:eeho.fa.us2.oraclecloud.com:cx_1", "eeho", "CX_1"),
    ("mygreenhouse", "https://my.greenhouse.io/users/sign_in?x=1",
     "mygreenhouse:my.greenhouse.io:", None, ""),
])
def test_portal_identity_per_vendor(vendor, url, key, tenant_id, site):
    assert portal_identity(vendor, url) == (key, tenant_id, url.split("/")[2].lower() if vendor != "mygreenhouse"
                                            else "my.greenhouse.io", site)


def test_portal_identity_keys_a_tenant_site_not_a_posting():
    first = portal_identity("taleo", "https://acme.taleo.net/careersection/2/jobdetail.ftl?job=1")[0]
    second = portal_identity("taleo", "https://acme.taleo.net/careersection/2/jobdetail.ftl?job=2")[0]
    other = portal_identity("taleo", "https://acme.taleo.net/careersection/3/jobdetail.ftl?job=1")[0]
    assert first == second != other
    sf_a = portal_identity("successfactors", "https://career4.successfactors.com/career?company=A&career_job_req_id=1")
    sf_b = portal_identity("successfactors", "https://career4.successfactors.com/career?company=B&career_job_req_id=1")
    assert sf_a[0] != sf_b[0]
    assert portal_identity("mygreenhouse", "https://my.greenhouse.io/a")[0] == portal_identity(
        "mygreenhouse", "https://my.greenhouse.io/b/c")[0]


def test_oracle_refuses_every_shared_oci_service_label():
    # The modelled list is refused outright, even in the `.fa.` shape.
    from server.services.hunter.portal_vendors import ORACLE_SHARED_SERVICES, vendor_for_host

    path = "/hcmUI/CandidateExperience/en/sites/CX/job/1"
    for label in ORACLE_SHARED_SERVICES:
        assert vendor_for_host(f"{label}.fa.us2.oraclecloud.com", path) is None, label
    assert vendor_for_host("eeho.fa.us2.oraclecloud.com", path) == "oracle"
    assert vendor_for_host("eeho.fa.us2.oraclecloud.com", "/x" + path) is None
