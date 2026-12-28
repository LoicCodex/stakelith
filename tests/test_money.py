"""The amounts of the site, in the currency of the visitor or in the one they chose."""
import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

TESTS = Path(__file__).resolve().parent
PUBLISHED = json.loads((TESTS.parent / "site" / "platforms.json").read_text(encoding="utf-8"))
RATES = {"USD": 1.07, "GBP": .84, "CHF": .92, "MAD": 11.0, "JPY": 173.0, "KWD": .33, "XOF": 655.957}
PLATFORMS = {"list": [], "prices": {"SOL": 60, "USD": .94}, "exchange": RATES}

if not shutil.which("node"):
    pytest.skip("Node is needed to write amounts outside a browser", allow_module_level=True)


def site(browser="fr-FR", stored=None, language="fr", amount=1234.5678901, platforms=PLATFORMS):
    order = {"language": language, "browser": browser, "stored": stored, "platforms": platforms, "amount": amount}
    result = subprocess.run(["node", TESTS / "money.mjs", json.dumps(order)], capture_output=True, text=True, encoding="utf-8", timeout=30)
    assert result.returncode == 0, result.stderr
    return json.loads(re.sub("[\u00a0\u202f]", " ", result.stdout))


@pytest.mark.parametrize("browser, currency", [
    ("fr-FR", "EUR"), ("de", "EUR"), ("en-US", "USD"), ("en", "USD"), ("en-GB", "GBP"), ("fr-CH", "CHF"), ("fr-MA", "MAD"), ("ja", "JPY"),
    ("de-LI", "CHF"), ("fr-SN", "XOF"), ("es-EC", "USD"),
])
def test_at_first_the_currency_of_the_country(browser, currency):
    assert site(browser)["currency"] == currency


def test_then_the_one_we_choose():
    assert site("fr-FR", stored="JPY")["currency"] == "JPY"
    assert site("en-US", stored="EUR")["currency"] == "EUR"


def test_without_its_rate_we_stay_in_euros():
    without = {"list": [], "prices": {"SOL": 60}}
    shown = site("en-US", platforms=without)
    assert (shown["currency"], shown["prices"]) == ("EUR", {"SOL": 60})
    assert site("fr-FR", stored="MAD", platforms=without)["currency"] == "EUR"


def test_conversion():
    assert site(stored="MAD")["prices"] == pytest.approx({"SOL": 660, "USD": 10.34})
    # 100 USDC show $100, even if the central banks and the markets don't quite agree
    assert site(stored="USD")["prices"] == pytest.approx({"SOL": 60 / .94, "USD": 1})


@pytest.mark.parametrize("currency, money, rounded, millions, axis, growing", [
    ("EUR", "1 234,57 €", "1 235 €", "12,3 M €", "1 234,57 €", ["1 234,56", "7890 €"]),
    ("JPY", "1 235 ¥", "1 235 ¥", "12,3 M ¥", "1 235 ¥", ["1 234", ",5679 ¥"]),
    ("KWD", "1 234,568 KWD", "1 235 KWD", "12,3 M KWD", "1 234,568", ["1 234,567", "890 KWD"]),
    ("MAD", "1 234,57 MAD", "1 235 MAD", "12,3 M MAD", "1 234,57", ["1 234,56", "789 MAD"]),
])
def test_writing(currency, money, rounded, millions, axis, growing):
    shown = site(stored=currency, amount=1234.5678901)
    assert [shown[k] for k in ("money", "rounded", "millions", "axis", "growing")] == [money, rounded, millions, axis, growing]


def test_in_english_the_symbol_comes_first():
    shown = site("en-US", language="en")
    assert (shown["money"], shown["growing"]) == ("$1,234.57", ["$1,234.56", "7890"])


def test_the_menu_offers_every_published_rate():
    frequent, others = site(platforms=PUBLISHED)["menu"]
    assert [c["name"] for c in frequent[:2]] == ["Euro", "Dollar des États-Unis"] and len(frequent) == 8
    codes = [c["code"] for c in frequent + others]
    assert len(codes) == len(set(codes)) and set(codes) == {"EUR", *PUBLISHED["exchange"]}
    assert len(codes) > 150 and all(rate > 0 for rate in PUBLISHED["exchange"].values())


def test_a_country_finds_its_currency():
    places = {c["code"]: c["places"] for group in site()["menu"] for c in group}
    for currency, country in {"EUR": "France", "USD": "États-Unis", "GBP": "Royaume-Uni", "MAD": "Maroc", "XOF": "Sénégal"}.items():
        assert country in places[currency]
