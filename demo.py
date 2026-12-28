"""Builds the data of the site for when it is published alone, without a program behind it.

- site/demo.json: made-up wallets, put through the real calculations;
- site/platforms.json: the real platforms, measured when this script runs;
- site/validators.json: the real ranking of Solana validators, measured too;
- site/names.json: the name and commission of every Solana validator, even those out of the ranking.

With --measures, the demo is not rebuilt and we start from your own database. It keeps the rates of
the past days: Solana tokens are then measured over 30 days instead of one. Nothing that is written
comes from your wallets.
"""
import json
import os
import random
import sys
import tempfile
from pathlib import Path

WITH_DEMO = "--measures" not in sys.argv
if WITH_DEMO:
    os.environ["STAKING_DB"] = str(Path(tempfile.mkdtemp()) / "demo.db")

from staking import database, platforms, portfolio, sync  # noqa: E402 (the demo database has to be chosen first)
from staking.network import NetworkError  # noqa: E402

END = 1_798_400_000
EPOCH = 1126
DURATION = 93_600  # 26 hours
PROGRESS = .63
DAY = 86_400
VALIDATOR = "DemoValidator"
WALLETS = [
    (1, "solana", "DemoSoLana1111111111111111111111111111Demo", "Ledger", None, 1),
    (2, "ton", "EQDemo_MadeUpTonWallet_000000000000000000000Demo", "Tonkeeper", 600, 1),
    (3, "ethereum", "0xDe300000000000000000000000000000000000De", "ETH vault", 3.2, 1),
    (4, "bitcoin", "0xDe300000000000000000000000000000000000De", "BTC vault", None, 1),
    (5, "hyperliquid", "0xDe300000000000000000000000000000000000De", "My HYPE", None, 1),
    (6, "dollars", "0xDe300000000000000000000000000000000000De", "Dollar savings", None, 1),
]


def build():
    rng = random.Random(7)  # always the same demo
    for wallet in WALLETS:
        database.write("INSERT INTO wallets VALUES (?, ?, ?, ?, ?, ?)", wallet)
    database.save_info("prices", {"SOL": 55.8, "GRAM": .666, "ETH": 1474.0, "BTC": 46_000, "HYPE": 65.0, "USD": .934})
    database.save_info("solana", {"epoch": EPOCH, "start": END - PROGRESS * DURATION, "duration": DURATION,
                                  "end": END + (1 - PROGRESS) * DURATION, "epochs_per_year": 337.2, "inflation": .0349})
    # The site then entrusts these SOL to a real validator, picked from the ranking
    database.save_info("validators", {"list": [{"address": VALIDATOR, "name": "Demo validator", "commission": .05}]})
    build_rewards(rng)
    for wallet_id, token, balance, rate, per_day, irregularity in (
            (2, "tsTON", 540, 1.0721, .000309, .25), (3, "rETH", 1.9, 1.1532, .000061, .3),
            (3, "stETH", 1.1, 1.2204, .0000622, .2), (4, "LBTC", .062, 1.0012, .0000098, .4),
            (6, "sUSDS", 1450, 1.0604, .000102, .35), (6, "aUSDC", 1100, 1.1127, .000091, .6)):
        build_token(rng, wallet_id, token, balance, rate, per_day, irregularity)
    build_hype(rng)
    database.save_info("advertised", {"tsTON": .124})
    database.save_info("sync", {"date": END, "errors": []})
    return portfolio.state()


def build_rewards(rng):
    """A year of Solana rewards, with a few deposits along the way."""
    stake, deposits = 36.0, {EPOCH - 255: 18, EPOCH - 170: 32, EPOCH - 62: 27}
    for epoch in range(EPOCH - 330, EPOCH):
        stake += deposits.get(epoch, 0)
        gain = stake * 1.47e-4 * .95 * rng.gauss(1, .035)
        stake += gain
        database.write("INSERT INTO rewards VALUES (1, 'DemoStakeAccount', ?, ?, ?, ?)",
                       (epoch, END - int((EPOCH - 1 - epoch + PROGRESS) * DURATION), gain, stake))
    database.write("INSERT INTO accounts VALUES (1, 'DemoStakeAccount', ?, ?, '18446744073709551615')", (VALIDATOR, stake))


def build_token(rng, wallet, token, balance, rate, per_day, irregularity):
    """A year of rates for a liquid staking token."""
    points = []
    for day in range(365, -1, -1):
        rate *= 1 + per_day * max(0, rng.gauss(1, irregularity))
        points.append((END - day * DAY, rate))
    sync.save_rates(token, points)
    database.write("INSERT INTO balances VALUES (?, ?, ?, ?)", (wallet, token, sync.day(END), balance))


def build_hype(rng):
    """Seven months of HYPE, restaked every day."""
    stake, gains = 17.0, []
    for day in range(210, 0, -1):
        gain = stake * 5.9e-5 * rng.gauss(1, .03)
        gains.append((END - day * DAY, gain, stake))
        stake += gain
    wallet = next(w for w in database.read("SELECT * FROM wallets") if w["network"] == "hyperliquid")
    sync.save_delegation(wallet, {VALIDATOR: stake}, gains)
    database.save_info("hyperliquid", {VALIDATOR: {"name": "Demo validator", "commission": .04, "apy": .0218}})


def round_numbers(value):
    """Makes the file lighter: 8 significant digits are more than enough."""
    if isinstance(value, float):
        return float(f"{value:.8g}") if abs(value) < 1e8 else round(value)
    if isinstance(value, dict):
        return {key: round_numbers(v) for key, v in value.items()}
    return [round_numbers(v) for v in value] if isinstance(value, list) else value


def write(name, data):
    file = database.FOLDER / "site" / name
    file.write_text(json.dumps(round_numbers(data), ensure_ascii=False), encoding="utf-8")
    print(f"Written: {file} ({file.stat().st_size // 1000} KB)")


if __name__ == "__main__":
    database.prepare()
    if WITH_DEMO:
        write("demo.json", build())
    missing = []
    platforms.measure()
    if all(p["apy"] or p["advertised"] for p in platforms.state()["list"]):
        write("platforms.json", {key: v for key, v in platforms.state().items() if key != "running"})
    else:
        missing.append("platforms.json")
    try:
        sync.sync_ranking()
        write("validators.json", portfolio.comparison(include_mine=False))
        write("names.json", portfolio.validator_names())
    except NetworkError as error:
        print(error)
        missing.append("validators.json")
    if missing:
        raise SystemExit(f"A service didn't answer. Not changed: {', '.join(missing)}.")
