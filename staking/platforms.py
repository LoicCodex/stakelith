"""The main staking platforms of each crypto, and what they really pay.

We don't copy the advertised yield when we can measure it. Each staking token has a value that goes
up: we read it on two dates and do the maths.
"""
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from . import bitcoin, calculations, database, ethereum, hyperliquid, prices, solana, ton, tron
from .network import NetworkError, call
from .sync import save_rates

FALLBACK = database.FOLDER / "site" / "platforms.json"  # the last figures published with the code
MAX_AGE = 3600
MSOL = "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So"  # Marinade's token
MEASURES = ("apy", "advertised", "days", "total")
DAY = 86400

# The addresses of the sites come from CoinGecko and TonAPI: there are many fraudulent copies, so don't
# replace them with the first result of a search engine.
CATALOG = [
    {"id": "jito", "network": "solana", "name": "Jito", "token": "JitoSOL", "site": "https://www.jito.network/",
     "pool": "Jito4APyf642JPZPx3hGc6WWJ8zPKtRbRs4P815Awbb",
     "note": "Spreads deposits across many validators and passes on the MEV bonus."},
    {"id": "binance-sol", "network": "solana", "name": "Binance", "token": "BNSOL",
     "site": "https://www.binance.com/en/solana-staking", "pool": "Hr9pzexrBge3vgmBNRR8u42CNQgBXdHm4UkUN2DH4a7r",
     "note": "Handy if you already have an account there, but you depend on the platform."},
    {"id": "jupiter", "network": "solana", "name": "Jupiter", "token": "JupSOL", "site": "https://jup.ag/",
     "pool": "8VpRhuxa7sUUepdY3kQiTmX9rS5vx4WgaXiAnXq4KCtr",
     "note": "The staking token of Jupiter, Solana’s best-known exchange app."},
    {"id": "marinade", "network": "solana", "name": "Marinade", "token": "mSOL", "site": "https://marinade.finance/",
     "note": "One of Solana’s oldest pools. Also offers staking without a token."},
    {"id": "phantom", "network": "solana", "name": "Phantom", "token": "PSOL", "site": "https://phantom.com/",
     "pool": "pSPcvR8GmG9aKDUbn9nbKYjkxt9hxMS7kF1qqKJaPqJ",
     "note": "Done directly in the Phantom wallet."},
    {"id": "bybit", "network": "solana", "name": "Bybit", "token": "bbSOL",
     "site": "https://www.bybit.com/en/web3/staking/BybitSOL", "pool": "2aMLkB5p5gVvCwKkdSo5eZAL1WwhZbxezQr1wxiynRhq",
     "note": "Linked to the Bybit exchange."},
    {"id": "jpool", "network": "solana", "name": "JPool", "token": "JSOL", "site": "https://jpool.one/",
     "pool": "CtMyWsrUtAwXWiGr9WjHT5fC3p3fgV8cyGpLTo2LJzG1",
     "note": "A smaller pool that supports independent validators."},
    {"id": "blazestake", "network": "solana", "name": "SolBlaze", "token": "bSOL", "site": "https://stake.solblaze.org/",
     "pool": "stk9ApL5HeVAwPLr3TLhDXdZS8ptVu7zp6ov8HFDuMi",
     "note": "Also lets you choose which validator to support."},

    {"id": "tonstakers", "network": "ton", "name": "Tonstakers", "token": "tsTON", "site": "https://tonstakers.com/",
     "note": "The largest pool on the TON network. Stakelith can track its token."},
    {"id": "bemo", "network": "ton", "name": "bemo", "token": "stGRAM", "site": "https://bemo.fi/",
     "note": "A smaller pool, with a token that works like tsTON."},
    {"id": "hipo", "network": "ton", "name": "Hipo", "token": "hGRAM", "site": "https://hipo.finance/", "days": 365,
     "note": "Lends deposits to validators. Measured on the token’s price, so less precise."},
    {"id": "whales", "network": "ton", "name": "TON Whales", "token": None, "site": "https://tonwhales.com/staking",
     "note": "Classic staking, without a token: you need at least 50 GRAM."},

    {"id": "lido", "network": "ethereum", "name": "Lido", "token": "stETH", "site": "https://www.lido.fi",
     "note": "Ethereum’s most widely used staking token, accepted almost everywhere."},
    {"id": "etherfi", "network": "ethereum", "name": "ether.fi", "token": "weETH", "site": "https://www.ether.fi/",
     "note": "Also puts the ETH to work for other protocols: a little more gain, more risk."},
    {"id": "binance-eth", "network": "ethereum", "name": "Binance", "token": "WBETH",
     "site": "https://www.binance.com/en/wbeth",
     "note": "Handy if you already have an account there, but you depend on the platform."},
    {"id": "rocketpool", "network": "ethereum", "name": "Rocket Pool", "token": "rETH", "site": "https://rocketpool.net/",
     "note": "Anyone can run a validator there: it’s the most decentralized on the list."},
    {"id": "coinbase", "network": "ethereum", "name": "Coinbase", "token": "cbETH", "site": "https://www.coinbase.com/cbeth",
     "note": "The token of the American platform Coinbase, which holds the ETH for you."},
    {"id": "stakewise", "network": "ethereum", "name": "StakeWise", "token": "osETH", "site": "https://stakewise.io",
     "note": "You choose the vault, and so the operator that stakes for you."},
    {"id": "mantle", "network": "ethereum", "name": "mETH Protocol", "token": "mETH", "site": "https://www.mantle.xyz/meth",
     "note": "The staking token born around the Mantle network."},

    {"id": "babylon", "network": "bitcoin", "name": "Babylon", "token": None, "site": "https://babylonlabs.io/",
     "note": "Your BTC stay on Bitcoin, in your name. The reward is paid in BABY, another token."},
    {"id": "lombard", "network": "bitcoin", "name": "Lombard", "token": "LBTC", "site": "https://www.lombard.finance/",
     "note": "Turns your BTC into a token on Ethereum. Getting them back takes about 9 days."},
    {"id": "etherfi-btc", "network": "bitcoin", "name": "ether.fi", "token": "eBTC", "site": "https://www.ether.fi/",
     "note": "A BTC vault on Ethereum, spread across several protocols."},

    {"id": "aave-usdt", "network": "dollars", "name": "Aave", "token": "aUSDT", "site": "https://aave.com/",
     "note": "Your USDT is lent to borrowers who put up collateral larger than their debt."},
    {"id": "aave-usdc", "network": "dollars", "name": "Aave", "token": "aUSDC", "site": "https://aave.com/",
     "note": "Same idea with USDC. The rate changes with borrowing demand."},
    {"id": "sky", "network": "dollars", "name": "Sky", "token": "sUSDS", "site": "https://sky.money/",
     "note": "The savings product of the former MakerDAO. Its rate is set by a vote."},
    {"id": "ethena", "network": "dollars", "name": "Ethena", "token": "sUSDe", "site": "https://app.ethena.fi/",
     "note": "A dollar held up by bets on the price of ETH and BTC. Riskier than lending."},
    {"id": "maple-usdc", "network": "dollars", "name": "Maple", "token": "syrupUSDC", "site": "https://maple.finance/",
     "note": "Lends to companies chosen by Maple. Withdrawals can take several days."},
    {"id": "maple-usdt", "network": "dollars", "name": "Maple", "token": "syrupUSDT", "site": "https://maple.finance/",
     "note": "Same idea with USDT."},
    {"id": "compound-usdc", "network": "dollars", "name": "Compound", "token": "cUSDC", "site": "https://www.compound.xyz",
     "note": "One of the oldest lending services on Ethereum."},
    {"id": "compound-usdt", "network": "dollars", "name": "Compound", "token": "cUSDT", "site": "https://www.compound.xyz",
     "note": "Same idea with USDT."},
    {"id": "fluid-usdc", "network": "dollars", "name": "Fluid", "token": "fUSDC", "site": "https://fluid.io/",
     "note": "A newer lending service, linked to a trading platform."},
    {"id": "fluid-usdt", "network": "dollars", "name": "Fluid", "token": "fUSDT", "site": "https://fluid.io/",
     "note": "Same idea with USDT."},
    {"id": "steakhouse", "network": "dollars", "name": "Steakhouse", "token": "steakUSDC",
     "site": "https://www.steakhouse.financial/", "note": "A vault on Morpho. A team picks who the USDC is lent to."},

    {"id": "justlend", "network": "tron", "name": "JustLend", "token": "sTRX", "site": "https://app.justlend.org/#/strx",
     "note": "Votes for you, rents out your energy and gives you a token. It is the largest pool on TRON."},
    {"id": "vote", "network": "tron", "name": "Direct vote", "token": None, "site": "https://tronscan.org/#/sr/representatives",
     "note": "Your TRX stay with you. You pick a representative and claim your rewards yourself."},

    # On Hyperliquid, you choose a validator on a single page. They differ by their commission
    {"id": "hyper-foundation", "network": "hyperliquid", "name": "Hyper Foundation", "token": None, "site": "https://app.hyperliquid.xyz/staking",
     "validators": ["0x5ac99df645f3414876c816caa18b2d234024b487", "0xa82fe73bbd768bc15d1ef2f6142a21ff8bd762ad",
                    "0x80f0cd23da5bf3a0101110cfd0f89c8a69a1384d", "0xdf35aee8ef5658686142acd1e5ab5dbcdf8c51e8",
                    "0x66be52ec79f829cc88e5778a255e2cb9492798fd"],
     "note": "The network’s foundation, with five validators."},
    {"id": "unit", "network": "hyperliquid", "name": "Unit", "token": None, "site": "https://app.hyperliquid.xyz/staking",
     "validators": ["0xd6a72f04b9868d5d6050376d5d7b729f47305cec"],
     "note": "Run with Hyperliquid Strategies, a company listed on the Nasdaq."},
    {"id": "anchorage", "network": "hyperliquid", "name": "Anchorage", "token": None, "site": "https://app.hyperliquid.xyz/staking",
     "validators": ["0x420a4ed7b6bb361da586868adec2f2bb9ab75e66"],
     "note": "A US crypto bank, with Figment handling the technical side."},
    {"id": "hypurrscan", "network": "hyperliquid", "name": "Hypurrscan", "token": None, "site": "https://app.hyperliquid.xyz/staking",
     "validators": ["0xabcdeff4b3727b83a23697500eef089020df2cd2"],
     "note": "The site that lets you browse the Hyperliquid blockchain."},
    {"id": "nansen", "network": "hyperliquid", "name": "Nansen", "token": None, "site": "https://app.hyperliquid.xyz/staking",
     "validators": ["0xb8f45222a3246a2b0104696a1df26842007c5bc5"],
     "note": "A crypto analytics site, linked to the Hypurr collective."},
]

_lock = threading.Lock()


def state():
    """The catalog with its latest figures. A platform never measured here takes the published ones."""
    published = json.loads(FALLBACK.read_text(encoding="utf-8")) if FALLBACK.exists() else {"date": None, "list": []}
    data = database.read_info("platforms") or published
    measures = {p["id"]: p for p in published["list"]} | data.get("measures", {})
    return {
        "date": data["date"],
        "running": _lock.locked(),
        "solana": data.get("solana"),
        "prices": published.get("prices", {}) | data.get("prices", {}),
        "exchange": published.get("exchange", {}) | data.get("exchange", {}),
        "list": [{**{key: p[key] for key in ("id", "network", "name", "token", "site", "note")},
                  **{key: measures.get(p["id"], {}).get(key) for key in MEASURES}} for p in CATALOG],
    }


def refresh():
    """Starts a measurement if the last one is more than an hour old."""
    if not _lock.locked() and time.time() - database.read_info("platforms", {"date": 0})["date"] > MAX_AGE:
        threading.Thread(target=measure, daemon=True).start()


def measure():
    """Measures all the platforms. A source that is down keeps its last figures."""
    if not _lock.acquire(blocking=False):
        return
    try:
        current = database.read_info("platforms", {"measures": {}})
        sources = [_solana_network, _prices, _exchange, _solana_pools, _marinade, _ton, _ethereum, _babylon, _justlend,
                   _vote, _hyperliquid]
        with ThreadPoolExecutor(len(sources)) as workers:
            for result in workers.map(_attempt, sources):
                current["measures"].update(result.pop("measures", {}))
                current.update(result)
        database.save_info("platforms", {**current, "date": int(time.time())})
    finally:
        _lock.release()


def _attempt(source):
    try:
        return source()
    except (NetworkError, AttributeError, LookupError, TypeError, ValueError) as error:
        print(f"Platforms, {source.__name__}: {error!r}")
        return {}


def _prices():
    return {"prices": prices.in_euros()}


def _exchange():
    return {"exchange": prices.exchange_rates()}


def _from_history(token, days):
    """Yield measured over the last known days of this token."""
    points = [(r["date"], r["rate"]) for r in database.read(
        "SELECT * FROM rates WHERE token = ? AND date >= ? ORDER BY date", (token, time.time() - (days + 1) * DAY))]
    if len(points) < 2:
        return {}
    return {"apy": calculations.measured_apy(points), "days": round((points[-1][0] - points[0][0]) / DAY)}


# --- Solana -------------------------------------------------------------------------

def _solana_network():
    network = solana.network_state()
    start = time.time() - network["progress"] * network["duration"]
    return {"solana": {**network, "start": start, "end": start + network["duration"]}}


def _solana_pools():
    pools = {p["pool"]: p for p in CATALOG if "pool" in p}
    readings = solana.liquid_pools(list(pools))
    epoch = _solana_network()["solana"]
    measures = {}
    for address, reading in readings.items():
        p = pools[address]
        # The contract keeps its value at the start of the epoch and the one of the epoch before
        points = [(int(epoch["start"] - epoch["duration"]), reading["rate_before"] or 0),
                  (int(epoch["start"]), reading["rate"])]
        save_rates(p["token"], points)
        measures[p["id"]] = {"total": reading["total"], **_from_history(p["token"], 30)}
    return {"measures": measures}


def _marinade():
    # Marinade's contract has its own format: we go through their service
    def read(path):
        return call("GET", f"https://api.marinade.finance/msol/{path}", optional=True)
    tokens = float(solana.rpc_call("getTokenSupply", [MSOL])["value"]["uiAmountString"])
    return {"measures": {"marinade": {"apy": read("apy/30d")["value"], "days": 30,
                                      "total": tokens * read("price_sol")}}}


# --- TON -----------------------------------------------------------------------------

def _ton():
    pools = ton.pools()
    measures = {"whales": {"advertised": pools["whales"]["apy"], "total": pools["whales"]["total"]},
                "tonstakers": {"advertised": pools["liquidTF"]["apy"], "total": pools["liquidTF"]["total"]}}
    for p in CATALOG:
        if p["network"] != "ton" or not p["token"]:
            continue
        points, days = ton.rate_history(p["token"]), p.get("days", 30)
        recent = [x for x in points if x[0] >= points[-1][0] - days * DAY]
        measures.setdefault(p["id"], {"total": ton.tokens_issued(p["token"]) * points[-1][1]}).update(
            apy=calculations.measured_apy(recent), days=days)
    return {"measures": measures}


# --- Ethereum: tokens in ETH, in BTC and in dollars -----------------------------------------

def _ethereum():
    tracked = {p["token"]: p["id"] for p in CATALOG if p["token"] in ethereum.TOKENS}
    histories = ethereum.rate_history(list(tracked), [30, 90, 180, 365])
    current = ethereum.current_rates(list(tracked))
    totals = ethereum.totals(list(tracked))
    measures = {}
    for token, past in histories.items():
        points = [*past, current[token]]
        # Yields in BTC are so small that it takes a year to see them
        points = points if ethereum.TOKENS[token]["network"] == "bitcoin" else points[-2:]
        if len(points) < 2:
            continue
        value = 1 if "shares" in ethereum.TOKENS[token] else points[-1][1]
        measures[tracked[token]] = {
            "apy": calculations.measured_apy(points), "days": round((points[-1][0] - points[0][0]) / DAY),
            "total": totals[token] * value}
    return {"measures": measures}


def _babylon():
    s = bitcoin.statistics()
    return {"measures": {"babylon": {"advertised": s["apy"], "total": s["total"]}}}


# --- TRON and Hyperliquid ------------------------------------------------------------------

def _justlend():
    points, total = tron.strx(30)
    return {"measures": {"justlend": {"apy": calculations.measured_apy(points), "total": total,
                                      "days": round((points[-1][0] - points[0][0]) / DAY)}}}


def _vote():
    """No token to measure: the average reward follows from the rules of the network and from the votes."""
    elected = tron.representatives(count=tron.ELECTED).values()
    total = sum(e["total"] for e in elected)
    return {"measures": {"vote": {"advertised": sum(e["apy"] * e["total"] for e in elected) / total, "total": total}}}


def _hyperliquid():
    known, measures = hyperliquid.validators(), {}
    for p in CATALOG:
        chosen = [known[a] for a in p.get("validators", []) if a in known]
        if chosen:
            measures[p["id"]] = {"advertised": chosen[0]["apy"], "total": sum(v["total"] for v in chosen)}
    return {"measures": measures}
