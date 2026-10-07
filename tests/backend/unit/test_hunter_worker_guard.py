"""The worker's request guard is pure (R65)."""

import pytest

from server.hunter_worker import guard

HOSTS = {"boards.greenhouse.io", "*.greenhouse-assets.example"}


@pytest.mark.parametrize("url", [
    "https://boards.greenhouse.io/acme/jobs/1",
    "https://boards.greenhouse.io:443/acme",
    "https://BOARDS.greenhouse.io./x",
    "https://cdn.greenhouse-assets.example/app.js",
])
def test_declared_https_hosts_are_allowed(url):
    assert guard.allowed(url, HOSTS)


@pytest.mark.parametrize("url", [
    "http://boards.greenhouse.io/acme",
    "https://evil.example/",
    "https://greenhouse-assets.example/",
    "https://boards.greenhouse.io.evil.example/",
    "https://user:pw@boards.greenhouse.io/",
    "https://boards.greenhouse.io:8443/",
    "https://169.254.169.254/latest/meta-data/",
    "https://203.0.113.5/",
    "https://[::1]/",
    "https://2130706433/",
    "https://0x7f.1/",
    "https://127.1/",
    "ftp://boards.greenhouse.io/",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "",
    "https://",
])
def test_everything_else_is_refused(url):
    assert not guard.allowed(url, HOSTS)


def test_data_urls_only_for_images_and_fonts():
    assert guard.allowed("data:image/png;base64,AAAA", HOSTS)
    assert guard.allowed("data:font/woff2;base64,AAAA", HOSTS, "font")
    assert guard.allowed("data:image/svg+xml,<svg/>", HOSTS, "image")
    assert not guard.allowed("data:text/html,<script>1</script>", HOSTS)
    assert not guard.allowed("data:image/png;base64,AAAA", HOSTS, "script")
    assert not guard.allowed("data:application/javascript,1", HOSTS)


def test_loggable_drops_query_and_fragment():
    assert guard.loggable("https://a.example/p/q?token=secret#frag") == "https://a.example/p/q"
    assert guard.loggable("data:text/plain,secret") == "data:"
