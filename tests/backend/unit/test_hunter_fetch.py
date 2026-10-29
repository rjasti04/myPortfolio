"""R15: the job-description fetch is an SSRF guard first.

Driven through httpx.MockTransport with a stubbed resolver, so every case is
checked without touching the network.
"""

import asyncio
import gzip
import json

import httpx
import pytest

from server.services.hunter import fetch, links, postings
from server.services.hunter.fetch import FetchFailed, FetchRefused, guarded_get

PUBLIC = "93.184.216.34"


def resolver_for(table: dict):
    async def resolve(host: str):
        return table.get(host, [PUBLIC])

    return resolve


def transport(handler, calls):
    def wrapped(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return handler(request)

    return httpx.MockTransport(wrapped)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "url",
    [
        "https://example.com/jobs/1",
        "http://boards-api.greenhouse.io/v1/boards/acme/jobs/1",
        "https://boards-api.greenhouse.io:8443/v1/boards/acme/jobs/1",
        "https://user:pass@boards-api.greenhouse.io/v1/boards/acme/jobs/1",
        "https://www.linkedin.com/jobs/view/3912345678",
        "https://myworkdayjobs.com/x",
        "https://www.indeed.com/viewjob?jk=0123456789abcdef",
        "https://169.254.169.254/latest/meta-data/",
    ],
)
async def test_a_host_off_the_allowlist_is_refused_before_any_request(url):
    calls = []
    with pytest.raises(FetchRefused):
        await guarded_get(url, transport=transport(lambda r: httpx.Response(200), calls), resolver=resolver_for({}))
    assert calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "address",
    ["10.0.0.5", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "100.64.0.1", "::1",
     "fd00:ec2::254", "fe80::1", "::ffff:127.0.0.1", "0.0.0.0", "224.0.0.1",
     "64:ff9b::a9fe:a9fe", "64:ff9b::10.0.0.1", "64:ff9b:1::1", "2002:a00:1::1", "2001:0:4136:e378::1"],
)
async def test_private_loopback_link_local_and_metadata_resolution_is_refused(address):
    calls = []
    resolver = resolver_for({"boards-api.greenhouse.io": [PUBLIC, address]})
    with pytest.raises(FetchRefused) as refused:
        await guarded_get(
            "https://boards-api.greenhouse.io/v1/boards/acme/jobs/1",
            transport=transport(lambda r: httpx.Response(200), calls), resolver=resolver,
        )
    assert refused.value.reason == "private_address"
    assert calls == []


@pytest.mark.asyncio
async def test_every_redirect_hop_is_rechecked():
    calls = []

    def handler(request):
        if request.url.host == "acme.wd1.myworkdayjobs.com":
            return httpx.Response(302, headers={"location": "https://internal.wd1.myworkdayjobs.com/x"})
        return httpx.Response(200, text="should not be reached")

    resolver = resolver_for({"internal.wd1.myworkdayjobs.com": ["10.1.2.3"]})
    with pytest.raises(FetchRefused) as refused:
        await guarded_get("https://acme.wd1.myworkdayjobs.com/start", transport=transport(handler, calls), resolver=resolver)
    assert refused.value.reason == "private_address"
    assert calls == ["https://acme.wd1.myworkdayjobs.com/start"]


@pytest.mark.asyncio
async def test_a_redirect_off_the_allowlist_is_refused():
    calls = []

    def handler(request):
        return httpx.Response(301, headers={"location": "https://evil.example.com/"})

    with pytest.raises(FetchRefused) as refused:
        await guarded_get("https://api.lever.co/v0/postings/acme/x", transport=transport(handler, calls),
                          resolver=resolver_for({}))
    assert refused.value.reason == "host_not_allowed"
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_at_most_three_redirects():
    calls = []

    def handler(request):
        hop = int(request.url.params.get("hop", "0"))
        return httpx.Response(302, headers={"location": f"https://api.lever.co/v0/postings/acme/x?hop={hop + 1}"})

    with pytest.raises(FetchRefused) as refused:
        await guarded_get("https://api.lever.co/v0/postings/acme/x?hop=0", transport=transport(handler, calls),
                          resolver=resolver_for({}))
    assert refused.value.reason == "too_many_redirects"
    assert len(calls) == 4  # the request and three followed hops


@pytest.mark.asyncio
async def test_the_body_is_capped_at_2_mb():
    calls = []

    def handler(request):
        return httpx.Response(200, content=b"x" * (fetch.MAX_BODY_BYTES + 1))

    with pytest.raises(FetchRefused) as refused:
        await guarded_get("https://api.ashbyhq.com/posting-api/job-board/acme", transport=transport(handler, calls),
                          resolver=resolver_for({}))
    assert refused.value.reason == "body_too_large"


@pytest.mark.asyncio
async def test_a_compressed_body_is_inflated_under_the_same_cap():
    """A server that compresses although asked for identity: a small gzip body
    that inflates past 2 MB is refused, and one that stays under is decoded."""
    calls = []
    bomb = gzip.compress(b"x" * (fetch.MAX_BODY_BYTES + 1))
    small = gzip.compress(b'{"jobs": []}')

    async def streamed(payload):
        yield payload  # a real stream: httpx pre-reads (and decodes) a bytes body

    def handler(request):
        assert request.headers["accept-encoding"] == "identity"
        payload = bomb if "bomb" in request.url.path else small
        return httpx.Response(200, content=streamed(payload), headers={"Content-Encoding": "gzip"})

    with pytest.raises(FetchRefused) as refused:
        await guarded_get("https://api.ashbyhq.com/posting-api/job-board/bomb", transport=transport(handler, calls),
                          resolver=resolver_for({}))
    assert refused.value.reason == "body_too_large"
    assert len(bomb) < fetch.MAX_BODY_BYTES, "the wire size alone would have passed"
    result = await guarded_get("https://api.ashbyhq.com/posting-api/job-board/acme", transport=transport(handler, calls),
                               resolver=resolver_for({}))
    assert result.body == b'{"jobs": []}'


@pytest.mark.asyncio
async def test_the_request_is_capped_in_time(monkeypatch):
    monkeypatch.setattr(fetch, "TIMEOUT_SECONDS", 0.05)

    async def slow(request):
        await asyncio.sleep(1)
        return httpx.Response(200)

    with pytest.raises(FetchFailed) as failed:
        await guarded_get("https://api.ashbyhq.com/posting-api/job-board/acme", transport=httpx.MockTransport(slow),
                          resolver=resolver_for({}))
    assert failed.value.reason == "timeout"


def test_ten_seconds_and_two_megabytes_are_the_limits():
    assert fetch.TIMEOUT_SECONDS == 10.0
    assert fetch.MAX_BODY_BYTES == 2 * 1024 * 1024
    assert fetch.MAX_REDIRECTS == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [999, 429, 403])
async def test_linkedin_gets_one_guest_get_and_no_retry(status):
    calls = []
    link = links.classify("https://www.linkedin.com/jobs/view/3912345678")
    outcome = await postings.fetch_description(
        link, transport=transport(lambda r: httpx.Response(status), calls), resolver=resolver_for({})
    )
    assert outcome.block_reason == "jd_text_required"
    assert calls == ["https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/3912345678"]


@pytest.mark.asyncio
async def test_a_linkedin_authwall_redirect_ends_without_a_second_request():
    calls = []

    def handler(request):
        return httpx.Response(302, headers={"location": "https://www.linkedin.com/authwall?trk=x"})

    link = links.classify("https://www.linkedin.com/jobs/view/3912345678")
    outcome = await postings.fetch_description(link, transport=transport(handler, calls), resolver=resolver_for({}))
    assert outcome.block_reason == "jd_text_required"
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_an_indeed_url_is_never_fetched():
    calls = []
    link = links.classify("https://www.indeed.com/viewjob?jk=0123456789abcdef")
    outcome = await postings.fetch_description(
        link, transport=transport(lambda r: httpx.Response(200, text="x" * 500), calls), resolver=resolver_for({})
    )
    assert outcome.block_reason == "jd_text_required"
    assert calls == []


@pytest.mark.asyncio
async def test_greenhouse_api_gives_the_description_and_its_questions():
    calls = []
    payload = {
        "title": "Senior Backend Engineer",
        "company_name": "Acme",
        "location": {"name": "Remote - US"},
        "content": "&lt;p&gt;" + "Build payment systems with Kafka and PostgreSQL. " * 5 + "&lt;/p&gt;",
        "questions": [
            {"label": "LinkedIn Profile", "required": False, "fields": [{"name": "q1", "type": "input_text"}]},
            {"label": "Will you now or in the future require sponsorship?", "required": True,
             "fields": [{"name": "q2", "type": "multi_value_single_select",
                         "values": [{"label": "Yes", "value": 1}, {"label": "No", "value": 0}]}]},
        ],
    }
    link = links.classify("https://boards.greenhouse.io/acme/jobs/4012345")
    outcome = await postings.fetch_description(
        link, transport=transport(lambda r: httpx.Response(200, json=payload), calls), resolver=resolver_for({})
    )
    assert calls == ["https://boards-api.greenhouse.io/v1/boards/acme/jobs/4012345?questions=true"]
    assert outcome.block_reason is None and outcome.jd_source == "ats_api"
    assert "Kafka" in outcome.jd_text and "<p>" not in outcome.jd_text
    assert outcome.title == "Senior Backend Engineer" and outcome.company == "Acme"
    assert [q["label"] for q in outcome.form_schema] == [q["label"] for q in payload["questions"]]
    assert outcome.form_schema[1]["options"] == ["Yes", "No"]


def test_urls_are_logged_without_their_query_string():
    assert fetch.loggable("https://api.lever.co/v0/postings/acme/x?token=secret#frag") == (
        "https://api.lever.co/v0/postings/acme/x"
    )


@pytest.mark.asyncio
async def test_the_connection_is_pinned_to_a_rechecked_address():
    """DNS rebinding: an answer that turns private between the check and the
    connect is refused at the connect."""
    import httpcore

    backend = fetch._PinnedBackend(resolver_for({"api.lever.co": ["10.0.0.9"]}))
    with pytest.raises(httpcore.ConnectError):
        await backend.connect_tcp("api.lever.co", 443)
    assert isinstance(fetch.pinned_transport(resolver_for({})), httpx.AsyncHTTPTransport)


# --- R115: the Wikipedia summary path is the one new egress ------------------------------


@pytest.mark.parametrize("url", [
    "https://en.wikipedia.org/api/rest_v1/page/summary/Acme_Corporation",
    "https://en.wikipedia.org/api/rest_v1/page/summary/AT%26T",
])
def test_the_wikipedia_summary_path_is_allowed(url):
    assert fetch.host_allowed(url)


@pytest.mark.parametrize("url", [
    "https://en.wikipedia.org/api/rest_v1/page/summary/",
    "https://en.wikipedia.org/wiki/Acme_Corporation",
    "https://en.wikipedia.org/api/rest_v1/page/html/Acme_Corporation",
    "https://en.wikipedia.org/w/index.php?title=Acme",
    "http://en.wikipedia.org/api/rest_v1/page/summary/Acme",
    "https://en.wikipedia.org:8443/api/rest_v1/page/summary/Acme",
    "https://de.wikipedia.org/api/rest_v1/page/summary/Acme",
    "https://wikipedia.org/api/rest_v1/page/summary/Acme",
    "https://en.m.wikipedia.org/api/rest_v1/page/summary/Acme",
    "https://www.wikidata.org/api/rest_v1/page/summary/Acme",
])
def test_other_wikipedia_paths_and_hosts_stay_refused(url):
    assert not fetch.host_allowed(url)


@pytest.mark.asyncio
async def test_a_wikipedia_summary_is_fetched_through_the_guard():
    calls = []
    url = "https://en.wikipedia.org/api/rest_v1/page/summary/Acme"
    result = await guarded_get(
        url, transport=transport(lambda r: httpx.Response(200, json={"extract": "x"}), calls),
        resolver=resolver_for({}), accept="application/json",
    )
    assert result.status == 200 and calls == [url]


# --- the Workday search POST (spec 2026-10-28, R27) ---------------------------------------------

WORKDAY_SEARCH = "https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External_Careers/jobs"
SEARCH_BODY = {"appliedFacets": {}, "limit": 20, "offset": 0, "searchText": "Backend Engineer"}


@pytest.mark.asyncio
async def test_post_sends_json_to_a_workday_search():
    calls, seen = [], []

    def handler(request):
        seen.append((request.method, request.headers["content-type"], request.content))
        return httpx.Response(200, json={"total": 0, "jobPostings": []})

    result = await fetch.guarded_post_json(
        WORKDAY_SEARCH, SEARCH_BODY, transport=transport(handler, calls), resolver=resolver_for({})
    )
    assert result.status == 200 and calls == [WORKDAY_SEARCH]
    [(method, content_type, content)] = seen
    assert (method, content_type) == ("POST", "application/json")
    assert content == b'{"appliedFacets":{},"limit":20,"offset":0,"searchText":"Backend Engineer"}'


@pytest.mark.asyncio
@pytest.mark.parametrize("url", [
    "https://boards-api.greenhouse.io/wday/cxs/acme/site/jobs",  # allowlisted, but not Workday
    "https://acme.icims.com/wday/cxs/acme/site/jobs",
    "https://myworkdayjobs.com/wday/cxs/acme/site/jobs",
    "https://acme.wd5.myworkdayjobs.com.evil.example/wday/cxs/acme/site/jobs",
    "http://acme.wd5.myworkdayjobs.com/wday/cxs/acme/site/jobs",
    "https://acme.wd5.myworkdayjobs.com:8443/wday/cxs/acme/site/jobs",
])
async def test_post_refuses_a_wrong_host(url):
    calls = []
    with pytest.raises(FetchRefused):
        await fetch.guarded_post_json(url, SEARCH_BODY, transport=transport(lambda r: httpx.Response(200), calls),
                                      resolver=resolver_for({}))
    assert calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("path", [
    "/wday/cxs/acme/site/job/X_R-1", "/wday/cxs/acme/jobs", "/wday/cxs/acme/site/jobs/", "/wday/cxs/a/b/c/jobs",
    "/wday/cxs/acme/si.te/jobs", "/wday/cxs/acme/site/jobs?x=1", "/api/jobs", "/wday/cxs/%2e%2e/site/jobs",
    "/wday/cxs/acme/site/jobs?", "/wday/cxs/acme/site/jobs#",  # bare: the query and fragment are empty
])
async def test_post_refuses_a_wrong_path(path):
    calls = []
    with pytest.raises(FetchRefused):
        await fetch.guarded_post_json(f"https://acme.wd5.myworkdayjobs.com{path}", SEARCH_BODY,
                                      transport=transport(lambda r: httpx.Response(200), calls),
                                      resolver=resolver_for({}))
    assert calls == []


@pytest.mark.asyncio
async def test_post_refuses_a_large_body():
    calls = []
    with pytest.raises(FetchRefused) as refused:
        await fetch.guarded_post_json(WORKDAY_SEARCH, {**SEARCH_BODY, "searchText": "x" * 1024},
                                      transport=transport(lambda r: httpx.Response(200), calls),
                                      resolver=resolver_for({}))
    assert refused.value.reason == "post_body_too_large" and calls == []


@pytest.mark.asyncio
async def test_post_sends_utf8_and_caps_the_bytes_sent():
    """An astral character is 4 bytes of UTF-8, not a 12-byte escape pair, so
    100 of them fit under the 1 KB cap; the cap counts the bytes on the wire."""
    calls, seen = [], []

    def handler(request):
        seen.append(request.content)
        return httpx.Response(200, json={"total": 0, "jobPostings": []})

    text = "\U0001F680" * 100
    result = await fetch.guarded_post_json(
        WORKDAY_SEARCH, {**SEARCH_BODY, "searchText": text}, transport=transport(handler, calls),
        resolver=resolver_for({}),
    )
    [content] = seen
    assert result.status == 200 and text.encode("utf-8") in content and b"\\u" not in content
    assert json.loads(content.decode("utf-8"))["searchText"] == text
    with pytest.raises(FetchRefused) as refused:
        await fetch.guarded_post_json(WORKDAY_SEARCH, {**SEARCH_BODY, "searchText": "\U0001F680" * 250},
                                      transport=transport(handler, calls), resolver=resolver_for({}))
    assert refused.value.reason == "post_body_too_large" and len(calls) == 1
    with pytest.raises(FetchRefused) as refused:
        await fetch.guarded_post_json(WORKDAY_SEARCH, {**SEARCH_BODY, "searchText": "\ud800"},
                                      transport=transport(handler, calls), resolver=resolver_for({}))
    assert refused.value.reason == "post_body_unencodable" and len(calls) == 1


@pytest.mark.asyncio
async def test_a_body_is_never_sent_with_redirects_followed():
    calls = []
    with pytest.raises(ValueError):
        await fetch._guarded("POST", WORKDAY_SEARCH, transport=transport(lambda r: httpx.Response(200), calls),
                             resolver=resolver_for({}), headers={}, content=b"{}")
    assert calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [301, 302, 303, 304, 307, 308])
async def test_post_refuses_a_redirect(status):
    calls = []
    answer = httpx.Response(status, headers={"Location": "https://acme.wd5.myworkdayjobs.com/other"})
    with pytest.raises(FetchRefused) as refused:
        await fetch.guarded_post_json(WORKDAY_SEARCH, SEARCH_BODY, transport=transport(lambda r: answer, calls),
                                      resolver=resolver_for({}))
    assert refused.value.reason == "redirect_refused" and calls == [WORKDAY_SEARCH]


@pytest.mark.asyncio
@pytest.mark.parametrize("address", ["10.0.0.5", "127.0.0.1", "169.254.169.254", "::ffff:10.0.0.1"])
async def test_post_refuses_a_private_ip(address):
    calls = []
    with pytest.raises(FetchRefused) as refused:
        await fetch.guarded_post_json(
            WORKDAY_SEARCH, SEARCH_BODY, transport=transport(lambda r: httpx.Response(200), calls),
            resolver=resolver_for({"acme.wd5.myworkdayjobs.com": [address]}),
        )
    assert refused.value.reason == "private_address" and calls == []


@pytest.mark.asyncio
async def test_post_keeps_the_body_cap():
    calls = []
    big = httpx.Response(200, content=b"x" * (fetch.MAX_BODY_BYTES + 1))
    with pytest.raises(FetchRefused) as refused:
        await fetch.guarded_post_json(WORKDAY_SEARCH, SEARCH_BODY, transport=transport(lambda r: big, calls),
                                      resolver=resolver_for({}))
    assert refused.value.reason == "body_too_large"


# --- the paid keyword search's headers (spec 2026-10-28, R34) ------------------------------------

JSEARCH = "https://jsearch.p.rapidapi.com/search?query=Backend+Engineer&page=1&num_pages=1&date_posted=3days"
RAPIDAPI = {"X-RapidAPI-Key": "rk-test-key-0123456789", "X-RapidAPI-Host": "jsearch.p.rapidapi.com"}


@pytest.mark.asyncio
@pytest.mark.parametrize("url, headers", [
    # Headers go to JSearch's one endpoint only - not to an allowlisted vendor host.
    ("https://boards-api.greenhouse.io/v1/boards/acme/jobs", RAPIDAPI),
    ("https://jsearch.p.rapidapi.com/search-v2?query=x", RAPIDAPI),
    ("https://jsearch.p.rapidapi.com/", RAPIDAPI),
    ("https://other.p.rapidapi.com/search?query=x", RAPIDAPI),
    ("https://jsearch.p.rapidapi.com.evil.example/search?query=x", RAPIDAPI),
    ("http://jsearch.p.rapidapi.com/search?query=x", RAPIDAPI),
    ("https://jsearch.p.rapidapi.com:8443/search?query=x", RAPIDAPI),
    ("https://u:p@jsearch.p.rapidapi.com/search?query=x", RAPIDAPI),
    ("https://jsearch.p.rapidapi.com/search?query=x#f", RAPIDAPI),
    # Only `X-RapidAPI-` names, with printable ASCII values.
    (JSEARCH, {"Authorization": "Bearer x"}),
    (JSEARCH, {"Cookie": "a=b"}),
    (JSEARCH, {"X-RapidAPI-Key": "a\r\nX-Injected: 1"}),
    (JSEARCH, {"X-RapidAPI-Key": ""}),
    (JSEARCH, {"X-RapidAPI-Key": "k" * 513}),
    (JSEARCH, {"X-RapidAPI Key": "k"}),
    (JSEARCH, {"X-RapidAPI-Key": "kéy"}),
])
async def test_headers_only_for_jsearch(url, headers):
    calls = []
    with pytest.raises(FetchRefused) as refused:
        await guarded_get(url, headers=headers, transport=transport(lambda r: httpx.Response(200), calls),
                          resolver=resolver_for({}))
    assert refused.value.reason in ("headers_not_allowed", "header_not_allowed") and calls == []


@pytest.mark.asyncio
async def test_jsearch_is_reached_only_with_its_headers():
    """Without them, the host is off the allowlist like any other (a pasted
    link to it fetches nothing)."""
    calls = []
    with pytest.raises(FetchRefused) as refused:
        await guarded_get(JSEARCH, transport=transport(lambda r: httpx.Response(200), calls), resolver=resolver_for({}))
    assert refused.value.reason == "host_not_allowed" and calls == []
    assert not fetch.host_allowed(JSEARCH) and fetch.jsearch_allowed(JSEARCH)


@pytest.mark.asyncio
async def test_jsearch_gets_its_headers_and_no_redirect_is_followed():
    calls, seen = [], []

    def handler(request):
        seen.append(request.headers)
        return httpx.Response(200, json={"status": "OK", "data": []})

    result = await guarded_get(JSEARCH, headers=RAPIDAPI, transport=transport(handler, calls), resolver=resolver_for({}))
    assert result.status == 200 and calls == [JSEARCH]
    assert seen[0]["X-RapidAPI-Key"] == RAPIDAPI["X-RapidAPI-Key"] and seen[0]["X-RapidAPI-Host"] == RAPIDAPI["X-RapidAPI-Host"]

    # A 3xx would carry the key to its Location: refused, and never followed.
    calls.clear()
    moved = httpx.Response(302, headers={"Location": "https://boards-api.greenhouse.io/v1/boards/acme/jobs"})
    with pytest.raises(FetchRefused) as refused:
        await guarded_get(JSEARCH, headers=RAPIDAPI, transport=transport(lambda r: moved, calls), resolver=resolver_for({}))
    assert refused.value.reason == "redirect_refused" and calls == [JSEARCH]


@pytest.mark.asyncio
async def test_jsearch_still_refuses_a_private_address():
    calls = []
    with pytest.raises(FetchRefused) as refused:
        await guarded_get(JSEARCH, headers=RAPIDAPI, transport=transport(lambda r: httpx.Response(200), calls),
                          resolver=resolver_for({"jsearch.p.rapidapi.com": ["10.0.0.7"]}))
    assert refused.value.reason == "private_address" and calls == []


@pytest.mark.asyncio
async def test_extra_headers_never_ride_a_followed_redirect():
    calls = []
    with pytest.raises(ValueError):
        await fetch._guarded("GET", JSEARCH, transport=transport(lambda r: httpx.Response(200), calls),
                             resolver=resolver_for({}), headers=dict(RAPIDAPI))
    assert calls == []
