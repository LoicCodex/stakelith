from math import exp

import pytest

from staking import calculations


def test_compound_apy():
    # 1% per month for a year gives 12.68%, and not 12%
    assert calculations.compound_apy(0.01, 12) == pytest.approx(0.126825, abs=1e-6)


def test_real_apy():
    assert calculations.real_apy(0.05, 0.05) == pytest.approx(0)
    assert calculations.real_apy(0.0475, 0.0349) == pytest.approx(0.01217, abs=1e-5)


def test_measured_apy_finds_a_steady_growth():
    day = 86400
    points = [(n * day, 1.16 * exp(0.11 * n * day / calculations.SECONDS_PER_YEAR)) for n in range(31)]
    assert calculations.measured_apy(points) == pytest.approx(exp(0.11) - 1)


def test_measured_apy_needs_two_dates():
    assert calculations.measured_apy([]) is None
    assert calculations.measured_apy([(0, 1.1)]) is None
    assert calculations.measured_apy([(5, 1.1), (5, 1.2)]) is None


EPOCH = 1125
NO_DETAILS = {"bonus": {}, "users": {}, "sample": None}


def validator(address, commission=0.0, stake=500_000, rate=1.5e-4, pace=1.0, active=True, variations=(1, 1, 1, 1), blocks=(200, 0)):
    """A validator tracked over 4 finished epochs, halfway through the next one."""
    credits = stake * calculations.LAMPORTS * rate
    by_epoch = {str(EPOCH - 3 + i): credits * e for i, e in enumerate(variations)}
    return {"address": address, "commission": commission, "stake": stake, "active": active, "blocks": list(blocks),
            "credits": {**by_epoch, str(EPOCH + 1): credits * variations[-1] * 0.5 * pace}}


def compare(entries, progress=0.5, measures=None, details=NO_DETAILS):
    return calculations.compare_validators(
        {"epoch": EPOCH, "progress": progress, "list": entries}, measures or {}, 337, details)


def addresses(ranked):
    return [v["address"] for v in ranked]


def test_ranking_from_best_to_worst():
    ranked = compare([validator("expensive", 0.10), validator("free"), validator("medium", 0.05)])
    assert addresses(ranked) == ["free", "medium", "expensive"]
    assert ranked[0]["apy"] == pytest.approx(1.00015 ** 337 - 1)
    assert ranked[1]["apy"] == pytest.approx((1 + 1.5e-4 * 0.95) ** 337 - 1)


def test_unreliable_validators_left_out():
    normal = [validator(f"n{i}") for i in range(5)]
    doubtful = [
        validator("small", stake=5_000),
        validator("stake that melted", rate=5e-4),
        validator("different pace", pace=0.6),
        validator("stopped", active=False),
        validator("no votes", rate=0),
        validator("private", commission=1.0),
    ]
    assert set(addresses(compare(normal + doubtful))) == {"n0", "n1", "n2", "n3", "n4"}


def test_start_of_epoch_is_too_early_to_compare_paces():
    assert addresses(compare([validator("a", pace=0.6)], progress=0.05)) == ["a"]


def test_my_validator_stays_and_uses_the_rate_really_received():
    mine = validator("mine", stake=5_000, rate=9e-4)
    ranked = compare([validator("a"), mine], measures={"mine": {EPOCH: 1e-4, EPOCH - 1: 1e-4}})
    assert addresses(ranked) == ["a", "mine"]
    assert ranked[1]["apy"] == pytest.approx(1.0001 ** 337 - 1)


def test_the_cautious_yield_penalizes_luck():
    """Same average: the regular validator comes before the one that got lucky once."""
    ranked = {v["address"]: v for v in compare(
        [*[validator(f"n{i}") for i in range(9)], validator("steady"),
         validator("lucky", variations=(0.9, 1.1, 0.9, 1.1))])}
    steady, lucky = ranked["steady"], ranked["lucky"]
    assert lucky["apy"] == pytest.approx(steady["apy"])
    assert steady["cautious"] == pytest.approx(steady["apy"])
    # Deviation of 10% over 4 epochs: the margin is 2 x 10% / sqrt(4) = 10%
    assert lucky["cautious"] == pytest.approx((1 + 1.5e-4 * 0.9) ** 337 - 1)
    assert (steady["risk"], lucky["risk"]) == ("low", "medium")


def test_risk_reasons():
    # Ten big validators: the first 4 are enough to hold a third of the stake
    big = [validator(f"g{i}", stake=1_000_000 - i) for i in range(10)]
    fragile = validator("fragile", stake=150_000, variations=(0.7, 1.1, 0.8, 1.1), blocks=(100, 5))
    ranked = {v["address"]: v for v in compare([*big, fragile])}
    assert ranked["fragile"]["risk"] == "high"
    assert ranked["fragile"]["reasons"] == ["irregular rewards", "missed blocks", "small validator"]
    assert ranked["g0"]["reasons"] == ["very high weight in the network"]
    assert ranked["g9"]["reasons"] == []


def test_a_single_missed_block_is_not_held_against_it():
    assert compare([validator("a", blocks=(8, 1)), *[validator(f"n{i}") for i in range(9)]])[0]["reasons"] == [
        "very high weight in the network"]


def test_bonus_and_users():
    [v] = compare([validator("a")], details={"bonus": {"a": 1e-5}, "users": {"a": 30}, "sample": 8 / 256})
    assert v["roi"] == pytest.approx(1.00016 ** 337 - 1)
    assert v["users"] == 960


def test_empty_ranking():
    assert compare([]) == []
