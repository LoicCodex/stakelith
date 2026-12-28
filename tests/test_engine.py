"""The engine of the published site, in JavaScript, gives the same results as the Python program.

Both read the same fake Internet, then we compare what they would show.
"""
import json
import re
import shutil
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import pytest
from test_ethereum import ME, FakeEthereum
from test_sync import FakeSolana

from staking import api, database, ethereum, network, portfolio, sync, ton

NODE = shutil.which("node")
if not NODE or int(re.search(r"\d+", subprocess.run([NODE, "--version"], capture_output=True, text=True).stdout)[0]) < 22:
    pytest.skip("Node 22 is needed to run the engine of the site", allow_module_level=True)

DAY = 86400
REPRESENTATIVE, SECOND = "T" + "R" * 33, "T" + "S" * 33
VALIDATOR = "0x" + "77" * 20
BC1 = "bc1" + "q" * 39


class FakeInternet:
    """Answers in place of each server, like the real one. Returns (status, answer)."""

    def __init__(self):
        self.solana, self.ethereum = FakeSolana(), FakeEthereum()
        self.solana.getBlockTime = lambda slot: int(time.time()) - (1126 - slot // 1000) * DAY
        tokens = ethereum.TOKENS
        self.ethereum.balances = {tokens["rETH"]["contract"]: 2 * 10**18, tokens["stETH"]["contract"]: 10**18,
                                  tokens["LBTC"]["contract"]: 5 * 10**7, tokens["aUSDT"]["contract"]: 1000 * 10**6,
                                  tokens["cUSDC"]["contract"]: 2**256 - 5}  # a debt with Compound

    def __call__(self, url, body):
        address = urlsplit(url)
        params = {key: v[0] for key, v in parse_qs(address.query).items()}
        if address.hostname in ("api.mainnet-beta.solana.com", "solana.api.pocket.network"):
            questions = body if isinstance(body, list) else [body]
            responses = [{"id": q["id"], "result": self.solana.answer(q["method"], q["params"])} for q in questions]
            return 200, responses if isinstance(body, list) else responses[0]
        if f"https://{address.hostname}" in (ethereum.PRESENT, ethereum.ARCHIVE):
            return 200, self.ethereum("POST", f"https://{address.hostname}", json=body)
        services = {"tonapi.io": self.ton, "api.trongrid.io": self.tron, "api.hyperliquid.xyz": self.hyperliquid,
                    "staking-api.babylonlabs.io": self.babylon, "api.coingecko.com": self.prices,
                    "kobe.mainnet.jito.network": lambda *_: {"validators": []}}
        response = services[address.hostname](address.path, params, body)
        return (404, {}) if response is None else (200, response)

    def prices(self, *_):
        return {name: {"eur": 2.0} for name in ("solana", "the-open-network", "ethereum", "bitcoin", "tron", "hyperliquid", "usd-coin")}

    def ton(self, path, params, _):
        if "/jettons/" in path:
            return {"balance": "50000000000"} if path.endswith(ton.TOKENS["tsTON"]) else None
        if path == "/v2/rates":
            return {"rates": {"EQ": {"prices": {"TON": 1.2}}}}
        if path == "/v2/rates/chart":
            midnight = int(time.time()) // DAY * DAY
            return {"points": [[midnight - n * DAY, 1.2 - n * .0004] for n in range(1, 41)]}
        return {"pool": {"apy": 12.4}}

    def tron(self, path, params, body):
        if path.endswith("/transactions"):
            withdrawals = [(int(time.time()) - n * DAY, 5_000_000 + n) for n in (2, 5, 9)]
            if "fingerprint" not in params:
                return {"data": [{"block_timestamp": withdrawals[0][0] * 1000, "withdraw_amount": withdrawals[0][1]}, {}],
                        "meta": {"fingerprint": "next"}}
            return {"data": [{"block_timestamp": date * 1000, "withdraw_amount": amount} for date, amount in withdrawals[1:]], "meta": {}}
        return {
            "getaccount": {"votes": [{"vote_address": REPRESENTATIVE, "vote_count": 700}, {"vote_address": SECOND, "vote_count": 200}],
                           "frozenV2": [{"amount": 600_000_000}, {"type": "ENERGY", "amount": 300_500_000}, {"type": "TRON_POWER"}],
                           "account_resource": {"delegated_frozenV2_balance_for_energy": 99_500_000}},
            "getReward": {"reward": 1_250_000},
            "getchainparameters": {"chainParameter": [{"key": "getWitnessPayPerBlock", "value": 8_000_000}, {"key": "getOther"},
                                                      {"key": "getWitness127PayPerBlock", "value": 128_000_000}]},
            "listwitnesses": {"witnesses": [{"address": SECOND, "voteCount": 40_000_000_000, "url": "no address"},
                                            {"address": REPRESENTATIVE, "voteCount": 2_000_000_000, "url": "https://lighthouse.example/"},
                                            {"address": "T" + "Z" * 33, "url": "https://nobody.example"}]},
            "getBrokerage": {"brokerage": 20 if body and body.get("address") == SECOND else 5},
        }[path.split("/")[-1]]

    def hyperliquid(self, _path, _params, body):
        start = int(time.time()) - 40 * DAY
        return {
            "delegations": [{"validator": VALIDATOR, "amount": "104.0"}],
            "delegatorRewards": [{"time": (start + n * DAY) * 1000 + 40, "source": s, "totalAmount": "0.1"}
                                 for n in range(1, 41) for s in ("delegation", "commission")][:41],
            "delegatorHistory": [{"time": start * 1000, "delta": {"delegate": {"amount": "100.0", "isUndelegate": False}}},
                                 {"time": (start + 5 * DAY) * 1000, "delta": {"delegate": {"amount": "0.1", "isUndelegate": True}}},
                                 {"time": start * 1000 - 9, "delta": {"cDeposit": {"amount": "100.0"}}}],
            "validatorSummaries": [{"validator": VALIDATOR, "name": " Dune ", "commission": "0.04", "isActive": True,
                                    "stake": 640_000_000_000, "stats": [["day", {}], ["month", {"predictedApr": "0.0215"}]]}],
        }[body["type"]]

    def babylon(self, path, params, _):
        if path.endswith("pubkey-lookup"):
            return {"data": {params["address"]: "key"}}
        return {"data": {"active_tvl": 25_000_000}}


@pytest.fixture
def internet(monkeypatch):
    moment = time.time()
    monkeypatch.setattr(time, "time", lambda: moment)  # nothing gets older between the two syncs
    fake = FakeInternet()

    class Response:
        headers = {}

        def __init__(self, status, content):
            self.status_code, self.ok, self.content = status, status < 400, content

        def json(self):
            return json.loads(json.dumps(self.content))

    def ask(_session, _method, url, params=None, json=None, timeout=None):
        return Response(*fake(url + ("?" + "&".join(f"{key}={v}" for key, v in params.items()) if params else ""), json))
    monkeypatch.setattr(network.requests.Session, "request", ask)
    monkeypatch.setattr(sync, "RECENT_EPOCHS", 10)
    monkeypatch.setattr(sync, "FIRST_EPOCHS", 10)  # the published site does not see more of them
    return fake


def run_the_site(internet, wallets):
    """Opens the fake Internet to Node, and returns what the site would show."""
    class Server(BaseHTTPRequestHandler):
        def do_GET(self):
            url, size = unquote(self.path[2:]), int(self.headers.get("Content-Length", 0))
            files = {"names.json": portfolio.validator_names(), "platforms.json": {"prices": {}}}
            body = json.loads(self.rfile.read(size)) if size else None
            status, content = (200, files[url]) if url in files else internet(url, body)
            self.send_response(status)
            self.end_headers()
            self.wfile.write(json.dumps(content).encode())
        do_POST = do_GET

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Server) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            output = subprocess.run([NODE, str(Path(__file__).parent / "engine.mjs"), str(server.server_port),
                                     json.dumps(wallets)], capture_output=True, text=True, encoding="utf-8", timeout=50)
        finally:
            server.shutdown()
    assert output.returncode == 0, output.stderr
    return json.loads(output.stdout)


def compare(site, python, path=""):
    """The same keys everywhere, and the same numbers to within one millionth."""
    if isinstance(python, dict):
        assert set(site) == set(python), path
        for key in python:
            compare(site[key], python[key], f"{path}.{key}")
    elif isinstance(python, list):
        assert len(site) == len(python), path
        for i, (a, b) in enumerate(zip(site, python)):
            compare(a, b, f"{path}[{i}]")
    elif isinstance(python, (int, float)) and not isinstance(python, bool):
        # The two syncs take place a few seconds apart
        assert site == pytest.approx(python, rel=1e-6), path
    else:
        assert site == python, path


def test_same_result_everywhere(internet):
    wallets = [
        {"network": "solana", "address": "ADDRESS"}, {"network": "ton", "address": "UQ" + "a" * 46, "deposit": 40},
        {"network": "ethereum", "address": ME}, {"network": "bitcoin", "address": ME}, {"network": "dollars", "address": ME},
        {"network": "bitcoin", "address": BC1}, {"network": "tron", "address": "T" + "a" * 33},
        {"network": "hyperliquid", "address": ME, "name": "My HYPE"},
    ]
    for w in wallets:
        database.write("INSERT INTO wallets (network, address, name, deposit) VALUES (?, ?, ?, ?)",
                       (w["network"], w["address"], w.get("name") or api.NAMES[w["network"]], w.get("deposit")))
    assert sync.sync() == []
    python = portfolio.state()
    site = run_the_site(internet, wallets)["state"]
    assert site["sync"]["errors"] == []
    compare(site["prices"], python["prices"])
    compare(site["wallets"], python["wallets"])

    solana, _ton, eth, btc, dollars, babylon, trx, hype = python["wallets"]
    assert len(solana["gains"]) == 10 and solana["accounts"][0]["validator"] == "Lighthouse"
    assert [x["token"] for x in eth["positions"]] == ["rETH", "stETH"] and babylon["value"] == .25
    assert [x["token"] for x in btc["positions"]] == ["LBTC"]
    assert [x["token"] for x in dollars["positions"]] == ["aUSDT"], "a debt is not a deposit"
    assert dollars["value"] == pytest.approx(1100)
    # 1000 TRX locked, 100 of which don't vote: they have their own line, at 0%
    assert trx["value"] == 1000 and trx["claimable"] == 1.25 and len(trx["gains"]) == 3
    assert [(a["validator"], a["stake"]) for a in trx["accounts"]] == [("lighthouse.example", 700), ("no address", 200), (None, 100)]
    assert trx["accounts"][2]["apy"] == 0 and trx["apy"] > 0
    assert hype["accounts"][0]["validator"] == "Dune" and len(hype["gains"]) == 21 and hype["apy"] > .3


def test_a_0x_address_is_looked_for_everywhere(internet):
    site = run_the_site(internet, [{"network": "auto", "address": ME}])
    assert [w["network"] for w in site["state"]["wallets"]] == ["ethereum", "bitcoin", "dollars", "hyperliquid"]
    assert api._find_networks(ME) == ["ethereum", "bitcoin", "dollars", "hyperliquid"]
