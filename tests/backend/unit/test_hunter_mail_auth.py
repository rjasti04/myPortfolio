"""Authentication-Results parsing (RFC 8601): the sender controls text that providers echo into the header, so
quoting, comments and a second `@` must not forge a `dkim=pass` for someone else's domain."""

import pytest

from server.services.hunter.mail_auth import _authserv_id, dkim_pass_domains


@pytest.mark.parametrize("header, expected", [
    ("mx.google.com; dkim=pass header.i=@example.com header.s=s1; spf=pass smtp.mailfrom=a@b.example", {"example.com"}),
    ("mx.google.com; dkim=pass header.d=Example.COM header.s=s1", {"example.com"}),
    ("mx.google.com; dkim=pass header.i=user@sub.example.com", {"sub.example.com"}),
    # An id-less header (Exchange Online's form).
    ("dkim=pass header.d=example.com; spf=pass", {"example.com"}),
    # header.d wins over header.i.
    ("mx; dkim=pass header.d=a.example header.i=@b.example", {"a.example"}),
    # A failed or absent dkim result never counts.
    ("mx; dkim=fail header.d=example.com", set()),
    ("mx; spf=pass smtp.mailfrom=a@example.com", set()),
], ids=["i-tag", "d-tag", "i-with-local-part", "id-less", "d-over-i", "dkim-fail", "no-dkim"])
def test_honest_results_read_as_before(header, expected):
    assert dkim_pass_domains(header) == expected


@pytest.mark.parametrize("header", [
    # A quoted local-part with a second '@' in the DKIM i= tag.
    'mx.google.com; dkim=pass header.i="x@greenhouse-mail.io"@evil.com header.s=s1',
    # A ';' and a fake dkim clause inside the SPF comment and the quoted MAIL FROM.
    'mx.google.com; spf=pass (google.com: domain of "a;dkim=pass header.d=greenhouse-mail.io"@evil.com designates 1.2.3.4)'
    ' smtp.mailfrom="a;dkim=pass header.d=greenhouse-mail.io"@evil.com',
    # A comment that looks like a pass.
    "mx; dkim=fail (dkim=pass header.d=greenhouse-mail.io) header.d=evil.com",
    # A nested comment with an escaped parenthesis.
    "mx; dkim=fail (a (b) \\) dkim=pass header.d=greenhouse-mail.io) header.d=evil.com",
], ids=["quoted-i", "spf-injection", "comment-clause", "nested-comment"])
def test_a_forged_pass_for_someone_elses_domain_reads_as_nothing(header):
    assert "greenhouse-mail.io" not in dkim_pass_domains(header)


def test_a_second_at_takes_the_domain_after_the_last_one():
    assert dkim_pass_domains("mx; dkim=pass header.i=a@greenhouse-mail.io@evil.com") == {"evil.com"}


def test_the_authserv_id_is_read_through_comments_and_quotes():
    assert _authserv_id("mx.google.com (a;b); dkim=pass header.d=example.com") == "mx.google.com"
    assert _authserv_id("dkim=pass header.d=example.com") == ""
