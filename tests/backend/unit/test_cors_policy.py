"""R46: localhost CORS is a development default only.

`cors_policy` is pure, so these call it directly instead of reloading
settings, which would race other xdist workers importing it.
"""

from server.config.settings import cors_policy

DEV_REGEX = r"^https?://(localhost|127\.0\.0\.1)(:[0-9]+)?$"
PRODUCTION = ["https://rjasti.com", "https://www.rjasti.com"]


def _is_local(origin: str) -> bool:
    return "localhost" in origin or "127.0.0.1" in origin


def test_unset_origins_give_the_dev_list_and_the_localhost_regex():
    for raw in (None, "", "  , "):
        origins, regex = cors_policy(raw, None)
        assert regex == DEV_REGEX
        for port in (8888, 8889):
            for host in ("localhost", "127.0.0.1"):
                assert f"http://{host}:{port}" in origins
        assert "http://localhost:5500" in origins
        assert origins[-2:] == PRODUCTION


def test_set_origins_are_used_exactly_with_no_localhost_and_no_regex():
    origins, regex = cors_policy("https://admin.rjasti.com, https://example.org", None)
    assert origins == ["https://admin.rjasti.com", "https://example.org", *PRODUCTION]
    assert not any(_is_local(origin) for origin in origins)
    assert regex == ""


def test_an_explicit_regex_wins_when_origins_are_set():
    origins, regex = cors_policy("https://example.org", r"  ^https://.*\.example\.org$  ")
    assert regex == r"^https://.*\.example\.org$"
    assert not any(_is_local(origin) for origin in origins)


def test_an_explicit_empty_regex_disables_it_when_origins_are_unset():
    origins, regex = cors_policy(None, "")
    assert regex == ""
    assert "http://localhost:8888" in origins
    _, blank = cors_policy("", "   ")
    assert blank == ""


def test_origins_are_deduplicated():
    origins, _ = cors_policy(
        "https://rjasti.com, https://example.org, https://example.org, https://www.rjasti.com", None
    )
    assert origins == ["https://rjasti.com", "https://example.org", "https://www.rjasti.com"]
    dev, _ = cors_policy(None, None)
    assert len(dev) == len(set(dev))
