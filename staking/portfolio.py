"""Prepares what the site shows, from the database. No network call here."""
from . import bitcoin, calculations, database, ethereum, sync
from .sync import day

CURRENCIES = {"solana": "SOL", "ton": "GRAM", "ethereum": "ETH", "bitcoin": "BTC", "dollars": "USD", "tron": "TRX",
              "hyperliquid": "HYPE"}
# Over how many days to measure a token. In BTC, the rewards are so small that it takes a year to see them.
MEASURE_DAYS = {"ton": 30, "ethereum": 30, "bitcoin": 365, "dollars": 30}


def state():
    network = database.read_info("solana")
    return {
        "sync": database.read_info("sync", {"date": None, "errors": []}),
        "running": sync.running(),
        "step": sync.step(),
        "prices": database.read_info("prices", {}),
        "solana": network,
        "wallets": [
            _solana_state(w, network) if w["network"] == "solana" else
            _liquid_state(w) if w["network"] in MEASURE_DAYS else _delegated_state(w)
            for w in wallets()
        ],
    }


def wallets():
    """In the order chosen on the site. New ones come last."""
    spots = {wallet_id: n for n, wallet_id in enumerate(database.read_info("order", []))}
    return sorted(database.read("SELECT * FROM wallets ORDER BY id"),
                  key=lambda w: spots.get(w["id"], len(spots)))


def shorten(address):
    return f"{address[:4]}…{address[-4:]}"


def _summary(w):
    return {
        "id": w["id"], "network": w["network"], "name": w["name"], "currency": CURRENCIES[w["network"]],
        "synced": bool(w["synced"]), "address": shorten(w["address"]),
    }


# --- Native staking on Solana ---------------------------------------------------

def _rates_by_epoch(lines):
    """Groups the accounts: {epoch: (date, reward, rate)}, in order."""
    epochs = {}
    for r in lines:
        date, gain, before = epochs.get(r["epoch"], (None, 0, 0))
        epochs[r["epoch"]] = (r["date"] or date, gain + r["amount"],
                              before + r["balance_after"] - r["amount"])
    return {e: (date, gain, gain / before) for e, (date, gain, before) in sorted(epochs.items()) if before > 0}


def _solana_apy(lines, network, count=10):
    """Compound annual yield, from the average of the last epochs."""
    rates = [rate for _, _, rate in _rates_by_epoch(lines).values()][-count:]
    if not rates or not network:
        return None
    return calculations.compound_apy(sum(rates) / len(rates), network["epochs_per_year"])


def _solana_state(w, network):
    lines = database.read(
        "SELECT * FROM rewards WHERE wallet_id = ? AND amount > 0 ORDER BY epoch", (w["id"],))
    known = {v["address"]: v for v in database.read_info("validators", {"list": []})["list"]}
    accounts = []
    for a in database.read("SELECT * FROM accounts WHERE wallet_id = ? ORDER BY stake DESC", (w["id"],)):
        v = known.get(a["validator"], {})
        accounts.append({
            "address": shorten(a["address"]),
            "stake": a["stake"],
            "validator": v.get("name") or shorten(a["validator"]),
            "commission": v.get("commission"),
            # A withdrawn stake still earns until the end of the epoch of the withdrawal
            "ended": bool(network) and int(a["end_epoch"]) < network["epoch"],
            "apy": _solana_apy([r for r in lines if r["account"] == a["address"]], network),
        })
    apy = _solana_apy(lines, network)
    return {
        **_summary(w),
        "value": sum(a["stake"] for a in accounts if not a["ended"]),
        "accounts": accounts,
        "apy": apy,
        "real_apy": (calculations.real_apy(apy, network["inflation"])
                     if apy is not None else None),
        "gains": [{"epoch": e, "date": date, "amount": gain, "rate": rate}
                  for e, (date, gain, rate) in _rates_by_epoch(lines).items()],
    }


# --- TRON and Hyperliquid: the stake is entrusted to a validator, who pays the rewards -----

def _delegated_state(w):
    known = database.read_info(w["network"], {})
    accounts = [{
        "address": None, "stake": a["stake"],
        "validator": known.get(a["validator"], {}).get("name") or (shorten(a["validator"]) if a["validator"] else None),
        "commission": known.get(a["validator"], {}).get("commission"),
        "ended": False,
        "apy": known.get(a["validator"], {}).get("apy", None if a["validator"] else 0),
    } for a in database.read("SELECT * FROM accounts WHERE wallet_id = ? ORDER BY stake DESC", (w["id"],))]
    value = sum(a["stake"] for a in accounts)
    gains = [{"date": r["date"], "amount": r["amount"], "rate": r["amount"] / (r["balance_after"] - r["amount"])}
             for r in database.read("SELECT * FROM rewards WHERE wallet_id = ? ORDER BY epoch", (w["id"],))
             if r["balance_after"] > r["amount"]]
    if w["network"] == "hyperliquid":  # one reward per day, restaked by itself
        recent = [g["rate"] for g in gains[-30:]]
        days, apy = 30, calculations.compound_apy(sum(recent) / len(recent), 365.25) if recent else None
    else:  # the rewards wait to be claimed: the yield comes from the rules of the network
        days, apy = None, sum(a["stake"] * (a["apy"] or 0) for a in accounts) / value if value else None
    return {**_summary(w), "value": value, "accounts": accounts, "apy": apy, "days": days, "gains": gains,
            "claimable": database.read_info("claimable", {}).get(str(w["id"]))}


# --- Tokens: the number of tokens does not move, their value goes up ----------

def _liquid_state(w):
    by_token = {}
    for r in database.read("SELECT * FROM balances WHERE wallet_id = ? ORDER BY day", (w["id"],)):
        by_token.setdefault(r["token"], []).append((r["day"], r["balance"]))
    advertised = database.read_info("advertised", {})
    positions, gains = [], {}
    for token, balances in by_token.items():
        balance = balances[-1][1]
        if token == bitcoin.TOKEN and balance:
            # Babylon pays in another token: the locked BTC don't grow
            positions.append({"token": token, "balance": balance, "rate": None, "value": balance, "apy": None,
                              "advertised": None})
            continue
        points = [(r["date"], r["rate"]) for r in database.read(
            "SELECT * FROM rates WHERE token = ? ORDER BY date", (token,))]
        if not points or not any(b for _, b in balances):
            continue
        rate = points[-1][1]
        # stETH and eETH are shown in ETH: their number grows, not their value
        in_shares = "shares" in ethereum.TOKENS.get(token, {})
        positions.append({"token": token, "balance": balance * rate if in_shares else balance,
                          "rate": None if in_shares else rate, "value": balance * rate,
                          "apy": calculations.measured_apy(_last_days(points, MEASURE_DAYS[w["network"]])),
                          "advertised": advertised.get(token)})
        for date, amount, value in _liquid_gains(balances, points):
            before = gains.get(day(date), (date, 0, 0))
            gains[day(date)] = (max(date, before[0]), before[1] + amount, before[2] + value)

    value = sum(x["value"] for x in positions)
    measured = [x for x in positions if x["apy"] is not None and x["value"]]
    return {
        **_summary(w),
        "value": value,
        "positions": sorted((x for x in positions if x["value"]), key=lambda x: x["value"], reverse=True),
        "days": MEASURE_DAYS[w["network"]],
        "deposit": w["deposit"],
        "total_gain": value - w["deposit"] if w["deposit"] and w["synced"] else None,
        # A token without a measured yield counts as zero, otherwise the counter would go too fast
        "apy": sum(x["apy"] * x["value"] for x in measured) / value if measured else None,
        "gains": [{"date": date, "amount": amount, "rate": amount / value}
                  for _, (date, amount, value) in sorted(gains.items()) if value],
    }


def _last_days(points, days):
    return [x for x in points if x[0] >= points[-1][0] - days * 86400]


def _liquid_gains(balances, points):
    """One (date, gain, value before the gain) per reading of the rate."""
    def balance_on(wanted_day):
        """Last known balance on that day. Before the first sync, we take the first one."""
        return next((b for d, b in reversed(balances) if d <= wanted_day), balances[0][1])

    for (day_before, before), (date, rate) in zip(points, points[1:]):
        balance = balance_on(day(day_before))
        yield date, balance * (rate - before), balance * before


# --- Validators ---------------------------------------------------------------------

def comparison(include_mine=True):
    """Comparable validators, with enough to rank them in several ways.

    Without yours, nothing in the result comes from your wallets: it can be published.
    """
    network, data = database.read_info("solana"), database.read_info("validators")
    if not network or not data:
        return {"epoch": None, "date": None, "list": []}
    measures = _received_rates(data["epoch"] - 5) if include_mine else {}
    details = database.read_info("validator_details", {"bonus": {}, "users": {}, "sample": None})
    ranked = calculations.compare_validators(data, measures, network["epochs_per_year"], details)
    return {
        "epoch": data["epoch"],
        "date": data.get("date"),
        "list": [{**{key: v[key] for key in calculations.COLUMNS}, "id": shorten(v["address"]),
                  "name": v["name"] or shorten(v["address"]), "mine": v["address"] in measures} for v in ranked],
    }


def validator_names():
    """{short address: [name, commission]} of each validator, for the published site."""
    known = database.read_info("validators", {"list": []})["list"]
    return {shorten(v["address"]): [v["name"], v["commission"]] for v in known}


def _received_rates(since):
    """What your validators really paid you: {validator: {epoch: rate}}."""
    rates = {}
    for r in database.read(
            """SELECT a.validator, r.epoch, SUM(r.amount) / SUM(r.balance_after - r.amount) AS rate
               FROM accounts a JOIN rewards r
                 ON r.wallet_id = a.wallet_id AND r.account = a.address
               WHERE r.amount > 0 AND r.balance_after > r.amount AND r.account != '' AND r.epoch > ?
               GROUP BY a.validator, r.epoch""", (since,)):
        rates.setdefault(r["validator"], {})[r["epoch"]] = r["rate"]
    return rates
