"""R115: the company brief keeps a bullet only when its quote is in the source it names."""

import pytest

from server.services.hunter import citations

SOURCES = {
    "S1": "Acme Payments is hiring a Senior Backend Engineer.\nWe value   ownership and clear writing.",
    "S2": "The company’s “payments platform” processes 2–3 billion events a day.",
}


def _brief(*bullets, heading="What they do"):
    return {"sections": [{"heading": heading, "bullets": list(bullets)}]}


def _bullet(source_id="S1", quote="hiring a Senior Backend Engineer", text="They are hiring backend engineers."):
    return {"text": text, "source_id": source_id, "quote": quote}


def test_an_exact_quote_is_kept():
    sections, dropped = citations.check(_brief(_bullet()), SOURCES)
    assert dropped == 0
    assert sections == [{"heading": "What they do", "bullets": [_bullet()]}]


def test_case_and_whitespace_are_folded():
    sections, dropped = citations.check(_brief(_bullet(quote="WE VALUE OWNERSHIP\n and   clear writing")), SOURCES)
    assert dropped == 0 and len(sections[0]["bullets"]) == 1


def test_curly_quotes_and_dashes_are_made_plain_on_both_sides():
    plain = _bullet("S2", quote="company's \"payments platform\" processes 2-3 billion")
    curly = _bullet("S2", quote="company’s “payments platform” processes 2—3 billion")
    sections, dropped = citations.check(_brief(plain, curly), SOURCES)
    assert dropped == 0 and len(sections[0]["bullets"]) == 2


@pytest.mark.parametrize("quote", ["Acme", "  hiring  ", "x" * 301])
def test_a_quote_too_short_or_too_long_is_dropped(quote):
    source = {"S1": SOURCES["S1"] + " " + "x" * 400}
    sections, dropped = citations.check(_brief(_bullet(quote=quote)), source)
    assert sections == [] and dropped == 1


def test_the_length_bounds_are_8_and_300():
    assert citations.quote_found("a" * 8, "a" * 8)
    assert not citations.quote_found("a" * 7, "a" * 7)
    assert citations.quote_found("a" * 300, "a" * 300)
    assert not citations.quote_found("a" * 301, "a" * 301)


def test_a_quote_from_another_source_is_dropped():
    sections, dropped = citations.check(_brief(_bullet("S2", quote="hiring a Senior Backend Engineer")), SOURCES)
    assert sections == [] and dropped == 1


def test_an_unknown_source_id_is_dropped():
    sections, dropped = citations.check(_brief(_bullet("S9"), _bullet(source_id=1)), SOURCES)
    assert sections == [] and dropped == 2


def test_an_invented_quote_is_dropped_and_its_neighbours_kept():
    invented = _bullet(quote="Acme was founded in 1998 by two engineers")
    sections, dropped = citations.check(_brief(_bullet(), invented, {"text": 5}), SOURCES)
    assert dropped == 2
    assert sections[0]["bullets"] == [_bullet()]


def test_a_section_with_no_survivor_is_dropped():
    data = {"sections": [
        {"heading": "Kept", "bullets": [_bullet()]},
        {"heading": "Gone", "bullets": [_bullet(quote="nothing like this appears anywhere")]},
        {"heading": "", "bullets": [_bullet()]},
        "not a section",
    ]}
    sections, dropped = citations.check(data, SOURCES)
    assert [section["heading"] for section in sections] == ["Kept"]
    assert dropped == 2


@pytest.mark.parametrize("data", [None, [], {"sections": "x"}, {"other": []}])
def test_a_reply_without_a_sections_list_is_a_model_failure(data):
    with pytest.raises(ValueError):
        citations.check(data, SOURCES)
