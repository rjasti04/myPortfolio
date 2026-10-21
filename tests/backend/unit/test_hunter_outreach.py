"""R111: the four fixed outreach templates - plain text, deterministic, every
`mailto:` component percent-encoded, no recipient without an email, and the
URL kept to MAILTO_MAX_CHARS by trimming the body."""

from urllib.parse import parse_qs, unquote, urlsplit

import pytest

from server.services.hunter import outreach


def _draft(template, **overrides):
    values = {
        "contact_name": "Grace Hopper",
        "contact_email": "grace@example.com",
        "sender_name": "Ada",
        "company": "Acme Payments",
        "role_title": "Senior Backend Engineer",
    }
    values.update(overrides)
    return outreach.draft(template, **values)


def _query(mailto):
    parts = urlsplit(mailto)
    assert parts.scheme == "mailto"
    return unquote(parts.path), {key: values[0] for key, values in parse_qs(parts.query).items()}


@pytest.mark.parametrize("template", outreach.TEMPLATES)
def test_each_template_names_the_people_and_the_role(template):
    result = _draft(template)
    assert set(result) == {"subject", "body", "mailto"}
    assert result["body"].startswith("Hi Grace,\n")
    assert result["body"].rstrip().endswith("Best regards,\nAda")
    assert "Acme Payments" in result["subject"] + result["body"]
    assert "Senior Backend Engineer" in result["subject"] + result["body"]
    assert "<" not in result["body"] and "\r" not in result["body"]
    assert result == _draft(template)  # deterministic


@pytest.mark.parametrize("template", outreach.TEMPLATES)
def test_each_template_reads_without_optional_values(template):
    result = _draft(template, contact_name=None, sender_name=None, company=None, role_title=None)
    assert result["body"].startswith("Hello,\n")
    assert result["body"].endswith("Best regards,")
    assert " at ." not in result["body"] and "  " not in result["body"]
    assert "None" not in result["subject"] + result["body"]


def test_the_mailto_is_addressed_and_encodes_every_component():
    result = _draft("referral_request", company="Smith & Sons?", contact_email="g.hopper+jobs@example.com")
    to, query = _query(result["mailto"])
    assert to == "g.hopper+jobs@example.com"
    assert result["mailto"].startswith("mailto:g.hopper%2Bjobs@example.com?subject=")
    assert "&" not in result["mailto"].split("&body=", 1)[1]
    assert " " not in result["mailto"] and "\n" not in result["mailto"]
    assert query["subject"] == result["subject"]
    assert query["body"] == result["body"].replace("\n", "\r\n")


def test_no_email_means_no_recipient():
    result = _draft("reconnect", contact_email=None)
    assert result["mailto"].startswith("mailto:?subject=")
    assert _query(result["mailto"])[0] == ""


def test_the_mailto_is_trimmed_to_its_cap_but_the_body_is_not():
    wide = "漢" * 200  # three UTF-8 bytes, nine URL characters each
    result = _draft("informational", company=wide, role_title=wide, sender_name=wide)
    assert len(result["mailto"]) <= outreach.MAILTO_MAX_CHARS
    assert len(result["mailto"]) > outreach.MAILTO_MAX_CHARS - 12
    _, query = _query(result["mailto"])
    assert result["body"].replace("\n", "\r\n").startswith(query["body"])
    assert len(query["body"]) < len(result["body"])


def test_interpolated_values_are_bounded_and_single_line():
    result = _draft("thank_you", role_title="Engineer\r\nBcc: someone@example.com " + "x" * 500)
    assert "\nBcc" not in result["body"]
    assert len(result["subject"]) <= outreach.SUBJECT_MAX_CHARS
    assert "x" * (outreach.FIELD_MAX_CHARS + 1) not in result["body"]


def test_first_name_is_the_first_word():
    assert outreach.first_name("  Grace  Brewster Hopper ") == "Grace"
    assert outreach.first_name(None) == ""


def test_an_unknown_template_is_refused():
    with pytest.raises(ValueError):
        _draft("cold_pitch")
