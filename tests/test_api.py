import pytest
from fastapi.testclient import TestClient

from staking import api, database

SOLANA = "7" * 44
TON = "EQ" + "a" * 46
ETHEREUM = "0x" + "aB" * 20


@pytest.fixture
def client(monkeypatch):
    syncs = []
    monkeypatch.setattr(api, "start_sync", lambda: syncs.append(1))
    with TestClient(api.app, base_url="http://127.0.0.1") as c:
        c.syncs = syncs
        yield c


def add(client, **fields):
    return client.post("/api/wallets", json={"network": "solana", "address": SOLANA, **fields})


def test_add_then_remove(client):
    assert add(client, name="Ledger").status_code == 201
    assert client.syncs == [1]
    w = client.get("/api/state").json()["wallets"][0]
    assert w["name"] == "Ledger"
    assert SOLANA not in client.get("/api/state").text  # only the shortened address gets out
    database.write("INSERT INTO rewards VALUES (?, 'S', 1, 1, 1, 1)", (w["id"],))
    removed = client.delete(f"/api/wallets/{w['id']}")
    assert removed.status_code == 200
    assert client.get("/api/state").json()["wallets"] == []
    assert database.read("SELECT * FROM rewards") == []
    assert client.delete(f"/api/wallets/{w['id']}").status_code == 404

    # "Track it again" sends back as is what the removal returned
    assert client.post("/api/wallets", json=removed.json()).status_code == 201
    assert client.get("/api/state").json()["wallets"][0]["name"] == "Ledger"


@pytest.mark.parametrize("fields", [
    {"address": "abandon " * 12},                 # recovery phrase
    {"address": "../../v2/status"},
    {"address": ""},
    {"address": TON},                             # TON address on the Solana network
    {"address": "0" + "7" * 43},                  # zero does not exist in base58
    {"network": "ton", "address": SOLANA},
    {"network": "bitcoin"},                        # Solana address on the Bitcoin network
    {"network": "ethereum", "address": "0x" + "ab" * 32},  # 64 digits: a private key!
    {"network": "bitcoin", "address": "1" + "A" * 33},     # old format, which Babylon does not accept
    {"network": "dogecoin"},
    {"network": "ton", "address": TON, "deposit": -5},
])
def test_refused_entries(client, fields):
    assert add(client, **fields).status_code == 422
    assert client.syncs == []
    assert database.read("SELECT * FROM wallets") == []


def test_already_tracked(client):
    add(client)
    assert add(client).status_code == 409


def test_reorder(client):
    def order():
        return [w["name"] for w in client.get("/api/state").json()["wallets"]]
    ids = {}
    for name, letter in (("A", "a"), ("B", "b"), ("C", "c")):
        add(client, name=name, network="ton", address="EQ" + letter * 46)
        ids[name] = client.get("/api/state").json()["wallets"][-1]["id"]
    assert order() == ["A", "B", "C"]
    assert client.put("/api/wallets", json=[ids["C"], ids["A"], ids["B"]]).status_code == 200
    assert order() == ["C", "A", "B"]

    add(client, name="New")
    assert order() == ["C", "A", "B", "New"]
    # Removed then put back, it takes its place again
    removed = client.delete(f"/api/wallets/{ids['A']}").json()
    assert order() == ["C", "B", "New"]
    client.post("/api/wallets", json=removed)
    assert order() == ["C", "A", "B", "New"]
    assert client.put("/api/wallets", json=["C"]).status_code == 422


def test_ton_addresses(client):
    assert add(client, network="ton", address=TON, deposit=12.5).status_code == 201
    assert add(client, network="ton", address="0:" + "ab" * 32).status_code == 201


def test_ethereum_and_bitcoin_addresses(client):
    assert add(client, network="ethereum", address=ETHEREUM).status_code == 201
    assert add(client, network="bitcoin", address=ETHEREUM).status_code == 201  # tokens in BTC
    assert add(client, network="bitcoin", address="bc1q" + "a" * 38).status_code == 201
    assert add(client, network="bitcoin", address="bc1p" + "a" * 58).status_code == 201


def test_outside_site_refused(client):
    assert client.get("/api/state", headers={"Host": "pirate-site.example"}).status_code == 400


def test_site_files(client):
    assert "Stakelith" in client.get("/").text
    script = client.get("/tracker.js")
    assert script.headers["content-type"].startswith("text/javascript")
    assert script.headers["cache-control"] == "no-cache"
    assert client.get("/../main.py").status_code == 404


def test_sync_at_startup(monkeypatch):
    syncs = []
    monkeypatch.setattr(api, "start_sync", lambda: syncs.append(1))
    with TestClient(api.app, base_url="http://127.0.0.1"):
        assert syncs == []  # no address to read
    database.write("INSERT INTO wallets (network, address, name) VALUES ('solana', 'A', 'A')")
    with TestClient(api.app, base_url="http://127.0.0.1"):
        assert syncs == [1]
    database.save_info("sync", {"date": api.time.time(), "errors": []})
    with TestClient(api.app, base_url="http://127.0.0.1"):
        assert syncs == [1]  # recent sync
    database.save_info("sync", {"date": api.time.time(), "errors": ["failure"]})
    with TestClient(api.app, base_url="http://127.0.0.1"):
        assert syncs == [1, 1]
