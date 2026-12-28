"""Reading HYPE staking on Hyperliquid. Rewards land every day, and restake themselves."""
from .network import call

URL = "https://api.hyperliquid.xyz/info"
UNIT = 1e8  # the total of a validator is given in hundred-millionths of HYPE


def _read(kind, **params):
    return call("POST", URL, json={"type": kind, **params})


def delegations(address):
    """{validator: HYPE entrusted}."""
    return {d["validator"]: float(d["amount"]) for d in _read("delegations", user=address) or []}


def rewards(address, stake):
    """One (date, amount, HYPE staked just before) per reward, from the oldest to the most recent.

    We know today's stake, the rewards and the past deposits. Going back in time, we take each of
    them out and find the stake of each day.
    """
    events = [(r["time"], float(r["totalAmount"]), r["source"]) for r in _read("delegatorRewards", user=address) or []]
    for e in _read("delegatorHistory", user=address) or []:
        deposit = e["delta"].get("delegate")
        if deposit:
            events.append((e["time"], float(deposit["amount"]) * (-1 if deposit["isUndelegate"] else 1), "deposit"))
    result = []
    for date, amount, source in sorted(events, reverse=True):
        stake -= amount
        if source == "delegation":  # "commission": what a validator earns, not a depositor
            result.append((date // 1000, amount, max(stake, 0)))
    return result[::-1]


def validators():
    """{address: {name, commission, apy, total}} of each validator in service."""
    result = {}
    for v in _read("validatorSummaries"):
        months = dict(v["stats"])["month"]
        result[v["validator"]] = {
            "name": v["name"].strip()[:40], "commission": float(v["commission"]),
            "apy": float(months["predictedApr"]) if v["isActive"] else 0, "total": v["stake"] / UNIT,
        }
    return result
