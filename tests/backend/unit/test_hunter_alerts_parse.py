"""R78: the job links in a job-alert body, found without fetching anything."""

from server.services.hunter.alerts import MAX_LINKS, extract_links, job_link

UUID = "5ac21346-8e0c-4494-8e7a-3eb92ff77902"


def test_linkedin_view_and_comm_links_become_the_canonical_job_url():
    body = (
        '<a href="https://www.linkedin.com/comm/jobs/view/3912345678/?trackingId=abc&amp;refId=x">One</a>'
        '<a href="https://www.linkedin.com/jobs/view/backend-engineer-at-acme-3912345679?trk=eml">Two</a>'
        '<a href="https://www.linkedin.com/comm/feed/?midToken=1">Feed</a>'
    )
    assert extract_links(body, None, "linkedin.com") == [
        "https://www.linkedin.com/jobs/view/3912345678",
        "https://www.linkedin.com/jobs/view/3912345679",
    ]


def test_indeed_needs_a_jk_on_a_job_path():
    text = (
        "https://www.indeed.com/rc/clk?jk=0123456789abcdef&from=ja\n"
        "https://www.indeed.com/viewjob?jk=fedcba9876543210\n"
        "https://www.indeed.com/pagead/clk?mo=r&ad=abc\n"
        "https://www.indeed.com/jobs?q=python\n"
    )
    assert extract_links(None, text, "indeed.com") == [
        "https://www.indeed.com/viewjob?jk=0123456789abcdef",
        "https://www.indeed.com/viewjob?jk=fedcba9876543210",
    ]


def test_an_ats_link_is_kept_only_with_a_real_key():
    text = (
        "https://boards.greenhouse.io/acme/jobs/4012345?gh_src=alert\n"
        f"https://jobs.lever.co/acme/{UUID}\n"
        "https://boards.greenhouse.io/acme\n"
        # R93 gave iCIMS job links a real key (`icims:{tenant}:{id}`); a page that is not a job still has none.
        "https://careers-acme.icims.com/about\n"
        "https://example.com/careers/1\n"
    )
    assert extract_links(None, text, "glassdoor.com") == [
        "https://boards.greenhouse.io/acme/jobs/4012345",
        f"https://jobs.lever.co/acme/{UUID}",
    ]


def test_known_redirectors_are_unwrapped_without_a_request():
    wrapped = [
        f"https://www.google.com/url?q=https://jobs.lever.co/acme/{UUID}&sa=D",
        "https://nam02.safelinks.protection.outlook.com/?url=https%3A%2F%2Fboards.greenhouse.io%2Facme%2Fjobs%2F77"
        "&data=x",
        "https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fwww.linkedin.com%2Fjobs%2Fview%2F3912345670",
    ]
    assert extract_links(None, "\n".join(wrapped), "example.com") == [
        f"https://jobs.lever.co/acme/{UUID}",
        "https://boards.greenhouse.io/acme/jobs/77",
        "https://www.linkedin.com/jobs/view/3912345670",
    ]


def test_a_click_host_on_the_senders_own_domain_is_unwrapped_but_an_opaque_one_is_dropped():
    text = (
        "https://click.ziprecruiter.com/t?url=https%3A%2F%2Fboards.greenhouse.io%2Fzip%2Fjobs%2F55\n"
        "https://click.other-tracker.com/t?url=https%3A%2F%2Fboards.greenhouse.io%2Fzip%2Fjobs%2F56\n"
        "https://lnkd.in/abcdEFG\n"
    )
    assert extract_links(None, text, "alerts.ziprecruiter.com") == ["https://boards.greenhouse.io/zip/jobs/55"]


def test_the_same_job_twice_is_one_link_and_the_total_is_capped():
    text = "\n".join(
        [f"https://www.linkedin.com/comm/jobs/view/{3900000000 + n}/?trackingId={n}" for n in range(40)]
        + ["https://www.linkedin.com/jobs/view/3900000000?refId=dup"]
    )
    found = extract_links(None, text, "linkedin.com")
    assert len(found) == MAX_LINKS == 25
    assert len(set(found)) == 25


def test_malformed_html_yields_what_it_can():
    body = (
        '<html><body><table><tr><td><a href="https://boards.greenhouse.io/acme/jobs/1"'
        '<a href=https://boards.greenhouse.io/acme/jobs/2>two</a><div><a href="javascript:alert(1)">x'
        '<a href="https://boards.greenhouse.io/acme/jobs/3">three</b></td'
    )
    found = extract_links(body, None, "greenhouse.io")
    assert "https://boards.greenhouse.io/acme/jobs/3" in found
    assert all(url.startswith("https://boards.greenhouse.io/acme/jobs/") for url in found)


def test_non_web_and_garbage_urls_are_not_links():
    assert job_link("javascript:alert(1)") is None
    assert job_link("mailto:jobs@acme.com") is None
    assert job_link("https://[::1") is None
    assert extract_links("<a href='https://[::1'>x</a>", "http://", "") == []
