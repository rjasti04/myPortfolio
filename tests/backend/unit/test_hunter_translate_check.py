"""R120: the translation consistency check is deterministic and locale-aware."""

import pytest

from server.services.hunter.translate_check import LANGUAGES, check, extract_numbers, number_forms


@pytest.mark.parametrize(
    "form", ["2,000", "2.000", "2 000", "2 000", "2 000", "2000"], ids=["comma", "dot", "space", "nbsp", "narrow-nbsp", "bare"]
)
def test_thousands_forms_are_one_value(form):
    assert [number.value for number in extract_numbers(f"about {form} users")] == ["2000"]


@pytest.mark.parametrize("form", ["1.5", "1,5", "1.50"])
def test_decimal_forms_are_one_value(form):
    assert [number.value for number in extract_numbers(f"grew {form}x")] == ["1.5"]


def test_grouped_and_decimal_marks_in_either_locale():
    assert number_forms("1,234.56") == number_forms("1.234,56") == {"1234.56"}


def test_percentages_and_years_are_kept_and_ranges_are_not_negatives():
    assert [n.value for n in extract_numbers("Cut cost 35% (35 %) from 2019-2023")] == ["35", "35", "2019", "2023"]


def test_a_space_between_a_year_and_a_number_does_not_join_them():
    assert [n.value for n in extract_numbers("in 2019 500 users")] == ["2019", "500"]


def test_identifiers_are_not_numbers():
    assert extract_numbers("p99 latency on EC2 and S3") == []


def test_a_faithful_translation_in_another_locale_passes():
    result = check(
        "Built a pipeline handling 40,000 events per second at Acme Payments; cut p99 by 1.5 seconds.",
        "Construí un pipeline de 40.000 eventos por segundo en Acme Payments; reduje el p99 en 1,5 segundos.",
        ["Acme Payments"],
    )
    assert result == {
        "passed": True,
        "numbers": {"missing": [], "extra": []},
        "entities": {"missing": []},
        "length_ratio": result["length_ratio"],
    }
    assert 0.5 <= result["length_ratio"] <= 2.5


def test_a_dropped_number_fails():
    result = check("Mentored 4 engineers across 3 teams.", "Fui mentor de 4 ingenieros en varios equipos.")
    assert result["passed"] is False
    assert result["numbers"] == {"missing": ["3"], "extra": []}


def test_an_invented_number_fails():
    result = check("Mentored engineers.", "Fui mentor de 12 ingenieros.")
    assert result["passed"] is False
    assert result["numbers"] == {"missing": [], "extra": ["12"]}


def test_a_translated_employer_name_fails():
    result = check("Senior engineer at Acme Payments.", "Ingeniero sénior en Pagos Acme.", ["Acme Payments"])
    assert result["passed"] is False
    assert result["entities"]["missing"] == ["Acme Payments"]


def test_a_glossary_term_the_source_does_not_use_is_not_required():
    # Nor does a short term match inside a longer word: "Go" is not in "Good".
    result = check("Good at mentoring.", "Bueno en tutoría.", ["Go", "Initech"])
    assert result["entities"]["missing"] == []


def test_entities_are_case_sensitive():
    assert check("Used Kafka daily.", "Usé kafka a diario.", ["Kafka"])["entities"]["missing"] == ["Kafka"]


def test_a_url_and_an_email_must_survive_verbatim():
    source = "Portfolio at https://ada.example.dev/work. Mail ada@example.com."
    kept = check(source, "Portafolio en https://ada.example.dev/work. Correo ada@example.com.")
    assert kept["entities"]["missing"] == []
    changed = check(source, "Portafolio en https://ada.example.dev/trabajo. Correo ada@ejemplo.com.")
    assert changed["entities"]["missing"] == ["https://ada.example.dev/work", "ada@example.com"]
    assert changed["passed"] is False


def test_a_term_next_to_cjk_text_still_counts():
    assert check("Built with Kafka.", "Kafkaで構築しました。構築しました。", ["Kafka"])["entities"]["missing"] == []


@pytest.mark.parametrize(
    ("target", "passes"),
    [("x" * 49, False), ("x" * 50, True), ("x" * 250, True), ("x" * 251, False)],
    ids=["too-short", "lower-bound", "upper-bound", "too-long"],
)
def test_the_length_ratio_bounds(target, passes):
    result = check("y" * 100, target)
    assert result["length_ratio"] == len(target) / 100
    assert result["passed"] is passes


def test_the_languages_are_the_specified_twelve():
    assert sorted(LANGUAGES) == sorted(["es", "fr", "de", "pt", "it", "nl", "pl", "sv", "hi", "ja", "ko", "zh"])


@pytest.mark.parametrize(
    ("lang", "length", "passes"),
    [("zh", 30, True), ("zh", 14, False), ("ja", 40, True), ("ko", 25, True), ("ko", 19, False), ("es", 30, False)],
)
def test_denser_scripts_have_their_own_length_band(lang, length, passes):
    """A faithful Chinese, Japanese or Korean translation runs far shorter than
    its English source; the Latin-script band would fail it."""
    result = check("y" * 100, "x" * length, target_lang=lang)
    assert result["passed"] is passes
