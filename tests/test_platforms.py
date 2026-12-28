"""The comparison of the staking platforms."""
import base64
import json
import struct
import time

import pytest

from staking import database, ethereum, platforms, prices, solana, ton
from staking.network import NetworkError

DAY = 86400


@pytest.fixture
def sources(monkeypatch):
    """All the sources down, except those a test repairs."""
    def fail():
        raise NetworkError("down")
    names = ["_solana_network", "_prices", "_exchange", "_solana_pools", "_marinade", "_ton", "_ethereum", "_babylon", "_justlend",
             "_vote", "_hyperliquid"]
    for name in names:
        function = lambda: fail()  # noqa: E731
        function.__name__ = name
        monkeypatch.setattr(platforms, name, function)
    return monkeypatch


def read(platform_id):
    return next(p for p in platforms.state()["list"] if p["id"] == platform_id)


def test_catalog():
    ids = [p["id"] for p in platforms.CATALOG]
    assert len(set(ids)) == len(ids)
    assert {p["network"] for p in platforms.CATALOG} == {"solana", "ton", "ethereum", "bitcoin", "dollars", "tron", "hyperliquid"}
    for p in platforms.CATALOG:
        assert p["site"].startswith("https://"), p["name"]
        if p["network"] in ("ethereum", "bitcoin", "dollars") and p["token"]:
            assert ethereum.TOKENS[p["token"]]["network"] == p["network"]
        if p["network"] == "ton" and p["token"]:
            assert p["token"] in ton.TOKENS


def test_without_a_measurement_we_show_the_published_figures(tmp_path, monkeypatch):
    published = tmp_path / "platforms.json"
    published.write_text(json.dumps({"date": 5, "prices": {"SOL": 60}, "list": [{"id": "lido", "apy": .026}]}))
    monkeypatch.setattr(platforms, "FALLBACK", published)
    assert platforms.state()["date"] == 5
    assert (read("lido")["apy"], read("lido")["site"]) == (.026, "https://www.lido.fi")
    assert read("jito")["apy"] is None


def test_a_source_that_is_down_keeps_its_last_figures(sources, capsys):
    sources.setattr(platforms, "_babylon", lambda: {"measures": {"babylon": {"advertised": .008, "total": 1300}}})
    platforms.measure()
    sources.setattr(platforms, "_babylon", lambda: {})
    sources.setattr(platforms, "_marinade", lambda: {"measures": {"marinade": {"apy": .05, "days": 30}}})
    platforms.measure()
    assert (read("babylon")["advertised"], read("marinade")["apy"]) == (.008, .05)
    assert "down" in capsys.readouterr().out
    assert not platforms.state()["running"]


def test_only_the_currencies_in_use_are_offered(monkeypatch):
    answers = {
        "currencies": [
            {"iso_code": "USD", "type": "currency", "iso_numeric": "840"}, {"iso_code": "MAD", "type": "currency", "iso_numeric": "504"},
            {"iso_code": "XDR", "type": "currency", "iso_numeric": "960"}, {"iso_code": "CNH", "type": "currency", "iso_numeric": None},
            {"iso_code": "XAU", "type": "metal", "iso_numeric": "959"}, {"iso_code": "BTC", "type": "crypto", "iso_numeric": None}],
        "rates": [{"date": "2026-12-28", "base": "EUR", "quote": q, "rate": r}
                  for q, r in {"USD": 1.0692, "MAD": 11.03, "XDR": .82, "CNH": 7.15, "XAU": .0003, "BTC": .00002}.items()],
    }
    monkeypatch.setattr(prices, "call", lambda method, url, **options: answers[url.rsplit("/", 1)[1]])
    assert prices.exchange_rates() == {"USD": 1.0692, "MAD": 11.03}


def test_without_new_exchange_rates_we_keep_the_last_ones(sources, tmp_path):
    published = tmp_path / "platforms.json"
    published.write_text(json.dumps({"date": 5, "exchange": {"USD": 1.05, "MAD": 11}, "list": []}))
    sources.setattr(platforms, "FALLBACK", published)
    assert platforms.state()["exchange"] == {"USD": 1.05, "MAD": 11}
    sources.setattr(platforms, "_exchange", lambda: {"exchange": {"USD": 1.07}})
    platforms.measure()
    assert platforms.state()["exchange"] == {"USD": 1.07, "MAD": 11}


def test_one_measurement_per_hour(sources):
    started = []
    sources.setattr(platforms, "measure", lambda: started.append(1))
    database.save_info("platforms", {"date": time.time() - 60, "measures": {}})
    platforms.refresh()
    assert started == []
    database.save_info("platforms", {"date": time.time() - 7200, "measures": {}})
    platforms.refresh()
    time.sleep(.05)
    assert started == [1]


def pool_account(total, tokens, total_before, tokens_before):
    """The bytes of a real pool account. The optional fields are empty, except a preferred validator."""
    return (bytes(258) + struct.pack("<3Q", total, tokens, 1126) + bytes(48) + struct.pack("<2Q", 100, 5)
            + b"\x00" + b"\x01" + bytes(32) + b"\x00" + bytes(32) + b"\x00" + bytes(1) + b"\x00" + bytes(17)
            + b"\x00" + bytes(16) + b"\x00" + struct.pack("<2Q", tokens_before, total_before))


def test_reading_a_pool_account(monkeypatch):
    raw = pool_account(1_300 * 10**9, 1_000 * 10**9, 1_298 * 10**9, 999 * 10**9)
    monkeypatch.setattr(solana, "rpc_call", lambda method, params: {
        "value": [{"data": [base64.b64encode(raw).decode(), "base64"]}, None]})
    readings = solana.liquid_pools(["POOL", "GONE"])
    assert list(readings) == ["POOL"]
    assert readings["POOL"] == {"total": 1300, "rate": 1.3, "rate_before": pytest.approx(1298 / 999), "fee": .05}


def test_yield_of_solana_pools(monkeypatch):
    """Two epochs read in the contract are enough for a first yield, which then gets more precise."""
    epoch = {"start": time.time() - 3600, "duration": DAY}
    monkeypatch.setattr(platforms, "_solana_network", lambda: {"solana": epoch})
    jito = next(p["pool"] for p in platforms.CATALOG if p["id"] == "jito")
    monkeypatch.setattr(solana, "liquid_pools", lambda pools: {
        jito: {"total": 9e6, "rate": 1.30018, "rate_before": 1.3}})
    measured = platforms._solana_pools()["measures"]["jito"]
    assert measured["apy"] == pytest.approx((1.30018 / 1.3) ** 365.25 - 1)
    assert (measured["days"], measured["total"]) == (1, 9e6)

    epoch["start"] += DAY
    monkeypatch.setattr(solana, "liquid_pools", lambda pools: {
        jito: {"total": 9e6, "rate": 1.30036, "rate_before": 1.30018}})
    assert platforms._solana_pools()["measures"]["jito"]["days"] == 2


def test_btc_yields_over_a_year(monkeypatch):
    """A yield in BTC is so small that a month is not enough to see it."""
    now = int(time.time())

    def point(days):
        return now - days * DAY, 1.01 * 1.004 ** (-days / 365.25)
    monkeypatch.setattr(ethereum, "rate_history", lambda tokens, days: {
        t: [point(n) for n in sorted(days, reverse=True)] for t in tokens})
    monkeypatch.setattr(ethereum, "current_rates", lambda tokens: {t: point(0) for t in tokens})
    monkeypatch.setattr(ethereum, "totals", lambda tokens: {t: 100 for t in tokens})
    measures = platforms._ethereum()["measures"]
    assert (measures["lombard"]["days"], measures["lido"]["days"]) == (365, 30)
    assert measures["lombard"]["apy"] == pytest.approx(.004)
    # stETH already counts ETH, rETH counts tokens worth more than one ETH
    assert (measures["lido"]["total"], measures["rocketpool"]["total"]) == (100, pytest.approx(101))


def test_marinade(monkeypatch):
    monkeypatch.setattr(solana, "rpc_call", lambda method, params: {"value": {"uiAmountString": "1500000.5"}})
    monkeypatch.setattr(platforms, "call", lambda method, url, optional: (
        1.4 if url.endswith("price_sol") else {"value": .051}))
    assert platforms._marinade()["measures"]["marinade"] == {
        "apy": .051, "days": 30, "total": pytest.approx(2_100_000.7)}
