"""Staking tokens in ETH and in BTC: a fake server answers like the contracts."""
import time

import pytest

from staking import bitcoin, database, ethereum, portfolio, prices, sync
from staking.network import NetworkError, NotFound

ME = "0x" + "ab" * 20
LAST_BLOCK = 24_000_000
DAY = 86400


class FakeEthereum:
    """Each token is worth 1.1 today and has grown by 3% a year."""

    def __init__(self):
        self.balances = {}  # {contract: raw balance}
        self.silent = set()  # the contracts that don't answer
        self.down = set()  # the servers that no longer answer
        self.sent = []  # (server, number of questions)

    def __call__(self, method, server, optional=False, json=None):
        self.sent.append((server, len(json)))
        if server in self.down:
            raise NetworkError("down")
        assert server == ethereum.PRESENT or len(json) <= 60, "the real server refuses larger batches"
        # The answers of a batch arrive out of order, and a single answer arrives without a list
        responses = [{"id": q["id"], **self.answer(server, q)} for q in reversed(json)]
        return responses[0] if server == ethereum.ARCHIVE and len(json) == 1 else responses

    def answer(self, server, question):
        if question["method"] == "eth_blockNumber":
            return {"result": hex(LAST_BLOCK)}
        [call, block] = question["params"]
        assert call["to"] == ethereum.MULTICALL
        if server == ethereum.PRESENT and block != "latest":
            return {"error": {"message": "Archive requests require a personal token."}}
        return {"result": self.multicall(call["data"], block)}

    def multicall(self, data, block):
        """Like the real contract: reads the list of questions, then returns (success, answer) for each one."""
        assert data.startswith("0x82ad56cb")
        raw = bytes.fromhex(data[10:])

        def integer(place):
            return int.from_bytes(raw[place:place + 32], "big")
        records = []
        for i in range(integer(32)):
            record = 64 + integer(64 + 32 * i)
            contract = "0x" + raw[record + 12:record + 32].hex()
            start = record + integer(record + 64)
            number = self.read(contract, "0x" + raw[start + 32:start + 32 + integer(start)].hex(), block)
            response = b"" if number is None else number.to_bytes(32, "big")
            records.append((number is not None).to_bytes(32, "big") + (64).to_bytes(32, "big")
                           + len(response).to_bytes(32, "big") + response)
        offsets = [32 * len(records) + sum(map(len, records[:i])) for i in range(len(records))]
        return "0x" + b"".join([n.to_bytes(32, "big") for n in (32, len(records), *offsets)] + records).hex()

    def date(self, block):
        number = LAST_BLOCK if block == "latest" else int(block, 16)
        return int(time.time()) - (LAST_BLOCK - number) * 12

    def read(self, contract, data, block):
        if contract in {c.lower() for c in self.silent}:
            return None
        if (contract, data) == (ethereum.MULTICALL.lower(), ethereum.DATE[1]):
            return self.date(block)
        if data.endswith(ME[2:]):
            return next((n for c, n in self.balances.items() if c.lower() == contract), 0)
        if data == ethereum.TOTAL_SUPPLY:
            return 1000 * 10**18
        years = (time.time() - self.date(block)) / (365.25 * DAY)
        aave = contract == ethereum.TOKENS["aUSDT"]["rate"]["contract"].lower()
        return int(1.1 * 1.03 ** -years * 10**18) * (10**9 if aave else 1)


@pytest.fixture
def blockchain(monkeypatch):
    fake = FakeEthereum()
    monkeypatch.setattr(ethereum, "call", fake)
    monkeypatch.setattr(prices, "in_euros", lambda: {"ETH": 1500.0, "BTC": 47000.0})
    return fake


def track(network, address=ME):
    database.write("INSERT INTO wallets (network, address, name) VALUES (?, ?, 'Test')", (network, address))
    assert sync.sync() == []
    return portfolio.state()["wallets"][0]


def test_wallet_in_eth(blockchain):
    blockchain.balances = {ethereum.TOKENS["rETH"]["contract"]: 2 * 10**18, ethereum.TOKENS["stETH"]["contract"]: 10**18}
    w = track("ethereum")
    reth, steth = sorted(w["positions"], key=lambda x: x["token"])
    assert (reth["token"], reth["balance"], reth["rate"]) == ("rETH", 2, pytest.approx(1.1))
    # The stETH balance is shown in ETH, like in a wallet
    assert (steth["token"], steth["balance"], steth["rate"]) == ("stETH", pytest.approx(1.1), None)
    assert w["value"] == pytest.approx(3 * 1.1)
    assert w["apy"] == pytest.approx(0.03, rel=0.01)
    # A year of gains, all positive
    assert sum(g["amount"] for g in w["gains"]) == pytest.approx(3 * 1.1 * (1 - 1 / 1.03), rel=0.02)


def test_only_owned_tokens_have_a_history(blockchain):
    blockchain.balances = {ethereum.TOKENS["cbETH"]["contract"]: 10**18}
    track("ethereum")
    assert {r["token"] for r in database.read("SELECT token FROM rates")} == {"cbETH"}


def test_the_second_server_takes_over(blockchain):
    blockchain.down = {ethereum.PRESENT}
    blockchain.balances = {ethereum.TOKENS["weETH"]["contract"]: 5 * 10**18}
    assert ethereum.balances(ME, ["ethereum"])["weETH"] == 5
    assert blockchain.sent == [(ethereum.PRESENT, 1), (ethereum.ARCHIVE, 1)]


def test_a_year_of_history_in_one_minute(blockchain):
    """The server of the past accepts 60 questions per minute, whatever the number of tokens."""
    blockchain.balances = {t["contract"]: 10**18 for t in ethereum.TOKENS.values()}
    track("ethereum")
    assert sum(n for server, n in blockchain.sent if server == ethereum.ARCHIVE) <= 60
    [oldest] = database.read("SELECT MIN(date) AS date FROM rates WHERE token = 'rETH'")
    assert (time.time() - oldest["date"]) / DAY > 350

    # At the next sync, the past is already known
    blockchain.sent.clear()
    assert sync.sync() == []
    assert ethereum.ARCHIVE not in {server for server, _ in blockchain.sent}


def test_without_the_past_the_value_stays_right(blockchain):
    blockchain.down = {ethereum.ARCHIVE}
    blockchain.balances = {ethereum.TOKENS["rETH"]["contract"]: 10**18}
    database.write("INSERT INTO wallets (network, address, name) VALUES ('ethereum', ?, 'Test')", (ME,))
    [error] = sync.sync()
    assert "Ethereum" in error
    w = portfolio.state()["wallets"][0]
    assert (w["value"], w["apy"]) == (pytest.approx(1.1), None)


def test_a_missing_balance_is_not_a_zero(blockchain):
    """Showing zero would suggest that the money is gone: an error is better."""
    blockchain.silent = {ethereum.TOKENS["stETH"]["contract"]}
    with pytest.raises(NetworkError):
        ethereum.balances(ME, ["ethereum"])


def test_btc_on_ethereum(blockchain):
    blockchain.balances = {ethereum.TOKENS["LBTC"]["contract"]: 25_000_000}
    w = track("bitcoin")
    assert [(x["token"], x["balance"]) for x in w["positions"]] == [("LBTC", 0.25)]
    assert w["value"] == pytest.approx(0.25 * 1.1)


@pytest.fixture
def babylon(monkeypatch):
    address, key = "bc1q" + "x" * 38, "02" * 32

    def call(method, url, params=None):
        path = url.removeprefix(bitcoin.URL)
        if path == "/v1/staker/pubkey-lookup":
            return {"data": {params["address"]: key} if params["address"] == address else {}}
        if path == "/v2/staker/stats":
            assert params["staker_pk_hex"] == key
            return {"data": {"active_tvl": 5_000_000}}
        raise NotFound("unknown")
    monkeypatch.setattr(bitcoin, "call", call)
    monkeypatch.setattr(prices, "in_euros", lambda: {"BTC": 47000.0})
    return address


def test_btc_locked_with_babylon(babylon):
    w = track("bitcoin", babylon)
    assert w["value"] == 0.05
    # The reward is paid in another token: no made-up yield in BTC
    assert (w["apy"], w["gains"], w["positions"][0]["rate"]) == (None, [], None)


def test_bitcoin_address_that_never_staked(babylon):
    w = track("bitcoin", "bc1q" + "z" * 38)
    assert (w["synced"], w["value"], w["positions"]) == (True, 0, [])
