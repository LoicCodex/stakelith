"""The full sync, with fake blockchains that answer like the real ones."""
import base64
import sqlite3
import threading
import time

import pytest

from staking import database, portfolio, prices, solana, sync, ton
from staking.network import NetworkError, NotFound

EPOCH = 1126
NEVER = "18446744073709551615"  # deactivationEpoch of an account that was never deactivated
DAY = 86400
VOTE = b"\x0b" * 32
VALIDATOR = solana.to_base58(VOTE)
PRICES = {"SOL": 60.0, "GRAM": 0.7}
TSTON_BALANCE = f"/accounts/ADDRESS/jettons/{ton.TOKENS['tsTON']}"
NOON = 1_798_372_800


def account(pubkey, voter=VALIDATOR, stake=100, end=NEVER):
    info = {"stake": {"delegation": {"voter": voter, "stake": str(int(stake * 1e9)), "activationEpoch": "900",
                                     "deactivationEpoch": end}}}
    return {"pubkey": pubkey, "account": {"owner": solana.STAKE_PROGRAM, "data": {"parsed": {"info": info}}}}


class FakeSolana:
    def __init__(self):
        self.accounts = [account("STAKE1")]
        self.direct = {}
        self.unrewarded = set()  # (account, epoch) pairs
        self.epochs_read = []
        self.failures = set()
        self.surveys = 0

    def __call__(self, requests):
        """Like the real server: an error on one question does not stop it from answering the others."""
        return [self.answer(method, params) for method, params in requests]

    def answer(self, method, params):
        if method in self.failures:
            return NetworkError("down")
        try:
            return getattr(self, method)(*params)
        except NetworkError as error:
            return error

    def getBlockProduction(self):
        return {"value": {"byIdentity": {"NODE": [200, 1]}}}

    def getProgramAccounts(self, program, options):
        if "dataSlice" in options:
            self.surveys += 1
            # Two surveyed wallets, one of them with two accounts at the same validator
            return [{"account": {"data": [base64.b64encode(w + bytes(48) + VOTE).decode(), "base64"]}}
                    for w in (b"\x07" * 32, b"\x07" * 32, b"\x07" + b"\x01" * 31)]
        if program == solana.CONFIG_PROGRAM:
            def info(name, identity, signed):
                keys = [{"pubkey": "Va1idator1nfo", "signer": False}, {"pubkey": identity, "signer": signed}]
                return {"account": {"data": {"parsed": {"type": "validatorInfo", "info": {"configData": {"name": name}, "keys": keys}}}}}
            return [info("Lighthouse", "NODE", True), info("Impostor", "NODE", False)]
        return self.accounts

    def getAccountInfo(self, address, options):
        return {"value": self.direct.get(address)}

    def getEpochInfo(self):
        return {"epoch": EPOCH, "slotIndex": 216_000, "slotsInEpoch": 432_000}

    def getRecentPerformanceSamples(self, count):
        return [{"samplePeriodSecs": 60, "numSlots": 277}] * count

    def getInflationRate(self):
        return {"total": 0.035}

    def getVoteAccounts(self):
        stake = 200_000 * 10**9
        credits = int(stake * 1.5e-4)
        return {"current": [{
            "votePubkey": VALIDATOR, "nodePubkey": "NODE", "activatedStake": stake,
            "inflationRewardsCommissionBps": 750, "commission": 7,
            "epochCredits": [[EPOCH - 1, 10 + credits, 10], [EPOCH, 10 + credits + credits // 2, 10 + credits]],
        }], "delinquent": []}

    def getInflationReward(self, addresses, options):
        assert len(addresses) <= 32, "the real server refuses more than 32 addresses"
        epoch = options["epoch"]
        self.epochs_read.append(epoch)
        return [None if (a, epoch) in self.unrewarded else {
            "epoch": epoch, "effectiveSlot": epoch * 1000, "amount": 10_000_000, "postBalance": 100_010_000_000,
        } for a in addresses]

    def getBlockTime(self, slot):
        return NOON - (EPOCH - slot // 1000) * DAY


@pytest.fixture
def chain(monkeypatch):
    fake = FakeSolana()
    monkeypatch.setattr(solana, "rpc_calls", fake)
    monkeypatch.setattr(solana, "mev_bonus", lambda epoch: {VALIDATOR: 3e-6})
    monkeypatch.setattr(prices, "in_euros", lambda: PRICES)
    monkeypatch.setattr(sync, "RECENT_EPOCHS", 3)
    monkeypatch.setattr(sync, "FIRST_EPOCHS", 5)
    return fake


@pytest.fixture
def tonapi(monkeypatch):
    responses = {
        "/rates": {"rates": {"EQ": {"prices": {"TON": 1.2}}}},
        "/rates/chart": {"points": [[NOON - n * DAY, 1.2 - n * 0.0004] for n in range(1, 41)]},
        f"/staking/pool/{ton.POOL}": {"pool": {"apy": 12.4}},
        TSTON_BALANCE: {"balance": "50000000000"},
    }

    def read(path, params=None):
        if path not in responses:
            raise NotFound("unknown")
        return responses[path]
    monkeypatch.setattr(ton, "read", read)
    monkeypatch.setattr(prices, "in_euros", lambda: PRICES)
    monkeypatch.setattr(sync.time, "time", lambda: NOON)
    return responses


def track(network, address="ADDRESS", deposit=None):
    database.write("INSERT INTO wallets (network, address, name, deposit) VALUES (?, ?, 'Test', ?)",
                   (network, address, deposit))


def first():
    return portfolio.state()["wallets"][0]


def test_full_solana_sync(chain):
    track("solana")
    assert sync.sync() == []
    w = first()
    assert w["value"] == 100
    assert [g["epoch"] for g in w["gains"]] == [1121, 1122, 1123, 1124, 1125]
    assert w["gains"][-1]["amount"] == pytest.approx(0.01)
    assert w["gains"][-1]["rate"] == pytest.approx(1e-4)
    per_year = portfolio.state()["solana"]["epochs_per_year"]
    assert w["apy"] == pytest.approx(1.0001 ** per_year - 1)
    assert w["real_apy"] == pytest.approx((1 + w["apy"]) / 1.035 - 1)
    # The unsigned name is ignored, and basis points come before the rounded commission
    assert w["accounts"][0]["validator"] == "Lighthouse"
    assert w["accounts"][0]["commission"] == 0.075


def test_an_epoch_already_read_is_not_asked_again(chain):
    track("solana")
    sync.sync()
    chain.epochs_read.clear()
    sync.sync()
    assert chain.epochs_read == []


def test_epoch_without_a_reward(chain):
    """An old empty epoch is noted. The last one is asked for again: the payment may arrive."""
    chain.unrewarded = {("STAKE1", 1122), ("STAKE1", 1125)}
    track("solana")
    sync.sync()
    assert [g["epoch"] for g in first()["gains"]] == [1121, 1123, 1124]
    chain.epochs_read.clear()
    chain.unrewarded.clear()
    sync.sync()
    assert chain.epochs_read == [1125]


def test_resumes_after_a_long_absence(chain, monkeypatch):
    track("solana")
    sync.sync()
    chain.epochs_read.clear()
    monkeypatch.setattr(chain, "getEpochInfo", lambda: {"epoch": EPOCH + 12, "slotIndex": 1, "slotsInEpoch": 432_000})
    # The catching up is cut by a failure after the most recent epochs
    reading = chain.getInflationReward

    def fail_on_old_ones(addresses, options):
        if options["epoch"] < 1134:
            raise NetworkError("down")
        return reading(addresses, options)
    monkeypatch.setattr(chain, "getInflationReward", fail_on_old_ones)
    assert sync.sync()
    monkeypatch.setattr(chain, "getInflationReward", reading)
    assert sync.sync() == []
    assert [g["epoch"] for g in first()["gains"]] == list(range(1121, 1138))
    assert len(chain.epochs_read) == len(set(chain.epochs_read))


def test_stake_account_address_accepted(chain):
    """The classic mistake: pasting the address of the stake account instead of the wallet."""
    chain.accounts = []
    chain.direct = {"STAKE9": account("STAKE9", stake=42)["account"]}
    track("solana", "STAKE9")
    assert sync.sync() == []
    assert first()["value"] == 42


def test_wallet_without_stake(chain):
    chain.accounts = []
    track("solana")
    assert sync.sync() == []
    w = first()
    assert (w["synced"], w["value"], w["gains"], w["apy"]) == (True, 0, [], None)


def test_a_withdrawn_account_no_longer_counts(chain):
    # A withdrawal during the current epoch still earns until the end of the epoch
    chain.accounts = [account("A", stake=10), account("B", stake=20, end=str(EPOCH)),
                      account("C", stake=90, end=str(EPOCH - 1))]
    track("solana")
    sync.sync()
    w = first()
    assert w["value"] == 30
    assert {a["stake"]: a["ended"] for a in w["accounts"]} == {90: True, 20: False, 10: False}


def test_an_account_never_counts_twice(chain):
    """The wallet and its stake account, both added."""
    track("solana", "WALLET")
    track("solana", "STAKE1")
    for _ in range(2):
        assert sync.sync() == []
        assert [w["value"] for w in portfolio.state()["wallets"]] == [100, 0]


def test_date_estimated_if_the_server_does_not_give_it(chain):
    track("solana")
    chain.failures = {"getBlockTime"}
    assert sync.sync() == []
    dates = [g["date"] for g in first()["gains"]]
    network = portfolio.state()["solana"]
    assert dates == sorted(dates)
    assert dates[-1] == pytest.approx(network["start"], abs=1)


def test_more_than_32_accounts(chain):
    chain.accounts = [account(f"S{i}", stake=1) for i in range(70)]
    track("solana")
    assert sync.sync() == []
    assert first()["gains"][-1]["amount"] == pytest.approx(0.7)


def test_one_failure_does_not_block_the_rest(chain, tonapi):
    track("solana")
    track("ton")
    chain.failures = {"getInflationReward"}
    errors = sync.sync()
    assert len(errors) == 1 and "down" in errors[0]
    state = portfolio.state()
    assert state["sync"]["errors"] == errors
    assert [w["value"] > 0 for w in state["wallets"]] == [True, True]


def test_slow_prices_do_not_delay_the_rest(chain, monkeypatch):
    arrived = threading.Event()
    monkeypatch.setattr(prices, "in_euros", lambda: arrived.wait(5) and PRICES)
    track("solana")
    thread = threading.Thread(target=sync.sync, daemon=True)
    thread.start()
    end = time.time() + 5
    while not (database.read_info("sync") and first()["gains"]) and time.time() < end:
        time.sleep(.01)
    assert first()["gains"] and portfolio.state()["prices"] == {} and portfolio.state()["running"]
    arrived.set()
    thread.join(5)
    assert portfolio.state()["prices"] == PRICES and not portfolio.state()["running"]


def test_address_added_during_a_sync(chain, tonapi, monkeypatch):
    """The running sync stops and starts again to read the new address too."""
    track("solana")
    reading = chain.getInflationReward
    added = []

    def read_then_add(addresses, options):
        if not added:
            added.append(True)
            track("ton")
            other = threading.Thread(target=sync.sync)
            other.start()
            other.join()
        return reading(addresses, options)
    monkeypatch.setattr(chain, "getInflationReward", read_then_add)
    assert sync.sync() == []
    solana_, ton_ = portfolio.state()["wallets"]
    assert ton_["synced"] and ton_["value"] == pytest.approx(60)
    assert len(solana_["gains"]) == 5
    assert len(chain.epochs_read) == len(set(chain.epochs_read))
    assert not portfolio.state()["running"]


def test_wallet_removed_during_a_sync(chain, monkeypatch):
    track("solana")

    def remove(slot):
        database.write("DELETE FROM wallets")
        return NOON
    monkeypatch.setattr(chain, "getBlockTime", remove)
    assert sync.sync() == []
    assert database.read("SELECT * FROM rewards") == []


def test_full_ton_sync(tonapi):
    track("ton", deposit=55)
    assert sync.sync() == []
    w = first()
    assert w["value"] == pytest.approx(60)
    assert w["total_gain"] == pytest.approx(5)
    assert w["positions"][0]["advertised"] == pytest.approx(0.124)
    assert w["apy"] == pytest.approx(1.0003344 ** 365.25 - 1, rel=0.01)
    assert len(w["gains"]) == 40
    assert w["gains"][-1]["amount"] == pytest.approx(50 * 0.0004)


def test_unexpected_answer(tonapi):
    """An empty answer gives a message, not a program that stops."""
    tonapi["/rates"] = {"rates": {}}
    track("ton")
    errors = sync.sync()
    assert len(errors) == 1 and "unexpected" in errors[0]
    assert not portfolio.state()["running"]


def test_ton_before_the_first_reading():
    track("ton", deposit=55)
    w = first()
    assert (w["synced"], w["value"], w["total_gain"], w["gains"]) == (False, 0, None, [])


def test_ton_address_without_tston(tonapi):
    track("ton", "UNKNOWN")
    assert sync.sync() == []
    w = first()
    assert (w["synced"], w["positions"], w["gains"]) == (True, [], [])


def test_a_new_deposit_does_not_inflate_past_rewards(tonapi, monkeypatch):
    track("ton")
    sync.sync()
    # The next day, the balance has doubled and the rate has gone up again
    monkeypatch.setattr(sync.time, "time", lambda: NOON + DAY)
    tonapi["/rates/chart"]["points"].append([NOON, 1.2])
    tonapi["/rates"]["rates"]["EQ"]["prices"]["TON"] = 1.2004
    tonapi[TSTON_BALANCE]["balance"] = "100000000000"
    sync.sync()
    w = first()
    assert w["positions"][0]["balance"] == 100
    assert w["gains"][-1]["amount"] == pytest.approx(50 * 0.0004)


def test_comparison(chain):
    track("solana")
    assert portfolio.comparison()["list"] == []
    sync.sync()
    a = portfolio.comparison()
    [mine] = a["list"]
    assert (a["epoch"], mine["name"], mine["mine"]) == (1125, "Lighthouse", True)
    # 2 wallets seen at each survey, and each survey reads 1 wallet out of 256
    assert chain.surveys == len(sync.SAMPLED_BYTES)
    assert mine["users"] == 2 * 256
    # The ROI adds the MEV bonus to the yield
    per_year = portfolio.state()["solana"]["epochs_per_year"]
    assert mine["apy"] == pytest.approx(1.0001 ** per_year - 1)
    assert mine["roi"] == pytest.approx((1 + 1e-4 + 3e-6) ** per_year - 1)


def test_the_published_ranking_says_nothing_about_you(chain):
    """Neither "yours", nor the rewards read in your wallets: this ranking goes on the Internet."""
    track("solana")
    sync.sync()
    with_mine = portfolio.comparison()["list"]
    sync.sync_ranking()
    without_mine = portfolio.comparison(include_mine=False)["list"]
    assert [v["mine"] for v in (*with_mine, *without_mine)] == [True, False]
    assert without_mine[0]["apy"] != with_mine[0]["apy"]
    database.write("DELETE FROM wallets")
    assert portfolio.comparison()["list"] == without_mine


def test_the_survey_is_not_redone_at_every_sync(chain):
    track("solana")
    sync.sync()
    sync.sync()
    assert chain.surveys == len(sync.SAMPLED_BYTES)


def test_the_ranking_survives_without_a_bonus(chain, monkeypatch):
    def fail(epoch):
        raise NetworkError("Jito is down")
    monkeypatch.setattr(solana, "mev_bonus", fail)
    track("solana")
    assert sync.sync() == []
    assert portfolio.comparison()["list"][0]["roi"] is None


def test_the_stake_of_each_epoch_is_kept(chain, monkeypatch):
    """Without this, a validator that grows would seem to have done a poor job before."""
    track("solana")
    sync.sync()
    reading = chain.getVoteAccounts

    def next_epoch():
        votes = reading()
        v = votes["current"][0]
        v["activatedStake"] *= 2
        v["epochCredits"] = [[EPOCH, 100, 10], [EPOCH + 1, 150, 100]]
        return votes
    monkeypatch.setattr(chain, "getVoteAccounts", next_epoch)
    monkeypatch.setattr(chain, "getEpochInfo", lambda: {"epoch": EPOCH + 1, "slotIndex": 1, "slotsInEpoch": 432_000})
    sync.sync()
    assert database.read_info("validators")["list"][0]["stakes"] == {"1126": 200_000, "1127": 400_000}


def test_upgrade_of_an_older_database(tmp_path, monkeypatch):
    """Version 2 had French names, in another folder. Everything comes along, and the old file stays."""
    old_file = tmp_path / "donnees" / "staking.db"
    old_file.parent.mkdir()
    db = sqlite3.connect(old_file)
    db.executescript(VERSION_2)
    db.close()
    monkeypatch.setattr(database, "FILE", tmp_path / "data" / "staking.db")
    database.prepare()
    database.prepare()  # the second time does nothing
    assert [(w["name"], w["deposit"]) for w in portfolio.wallets()] == [("Tonkeeper", 600), ("Ledger", None)]
    assert database.read("SELECT account, amount, balance_after FROM rewards") == [
        {"account": "S", "amount": 0.5, "balance_after": 13}]
    assert database.read("SELECT address, validator, end_epoch FROM accounts") == [
        {"address": "S", "validator": "V", "end_epoch": NEVER}]
    assert database.read("SELECT token, balance FROM balances") == [{"token": "tsTON", "balance": 50}]
    assert database.read("SELECT token, rate FROM rates") == [{"token": "tsTON", "rate": 1.19}]
    assert database.read_info("validators") == {
        "epoch": 1125, "progress": 0.5, "list": [{"address": "V", "name": "Lighthouse", "stakes": {"1125": 7}}]}
    assert old_file.exists()
    database.write("DELETE FROM wallets WHERE id = 1")
    assert database.read("SELECT * FROM rewards") == []


VERSION_2 = f"""
CREATE TABLE portefeuilles (id INTEGER PRIMARY KEY AUTOINCREMENT, reseau TEXT NOT NULL, adresse TEXT NOT NULL,
    nom TEXT NOT NULL, depot REAL, lu INTEGER NOT NULL DEFAULT 0, UNIQUE (reseau, adresse));
CREATE TABLE comptes (portefeuille_id INTEGER NOT NULL REFERENCES portefeuilles(id) ON DELETE CASCADE,
    adresse TEXT NOT NULL, validateur TEXT NOT NULL, stake REAL NOT NULL, epoch_fin TEXT NOT NULL,
    PRIMARY KEY (portefeuille_id, adresse));
CREATE TABLE recompenses (portefeuille_id INTEGER NOT NULL REFERENCES portefeuilles(id) ON DELETE CASCADE,
    compte TEXT NOT NULL, epoch INTEGER NOT NULL, date INTEGER, montant REAL NOT NULL, solde_apres REAL NOT NULL,
    PRIMARY KEY (portefeuille_id, compte, epoch));
CREATE TABLE soldes (portefeuille_id INTEGER NOT NULL REFERENCES portefeuilles(id) ON DELETE CASCADE,
    jeton TEXT NOT NULL, jour TEXT NOT NULL, solde REAL NOT NULL, PRIMARY KEY (portefeuille_id, jeton, jour));
CREATE TABLE taux (jeton TEXT NOT NULL, jour TEXT NOT NULL, date INTEGER NOT NULL, taux REAL NOT NULL,
    PRIMARY KEY (jeton, jour));
CREATE TABLE infos (cle TEXT PRIMARY KEY, valeur TEXT NOT NULL, date INTEGER NOT NULL);
INSERT INTO portefeuilles VALUES (1, 'solana', 'A', 'Ledger', NULL, 1), (2, 'ton', 'B', 'Tonkeeper', 600, 1);
INSERT INTO comptes VALUES (1, 'S', 'V', 13, '{NEVER}');
INSERT INTO recompenses VALUES (1, 'S', 1100, 1700000000, 0.5, 13);
INSERT INTO soldes VALUES (2, 'tsTON', '2026-12-27', 50);
INSERT INTO taux VALUES ('tsTON', '2026-12-27', {NOON}, 1.19);
INSERT INTO infos VALUES ('ordre', '[2, 1]', 0), ('validateurs', '{{"epoch": 1125, "avancement": 0.5,
    "liste": [{{"adresse": "V", "nom": "Lighthouse", "stakes": {{"1125": 7}}}}]}}', 0);
PRAGMA user_version = 2;
"""
