"""Reading TRX staking with TronGrid.

On TRON, you lock your TRX, then you vote. Each TRX gives one vote, and the 127 candidates with the
most votes share a reward at each block: the "super representative" you chose keeps part of it and
passes on the rest. You have to claim your rewards, they don't restake themselves.
"""
import time
from urllib.parse import urlsplit

from .calculations import SECONDS_PER_YEAR
from .network import call

URL = "https://api.trongrid.io"
SUN = 1e6  # 1 TRX = 1 million sun
BLOCKS_PER_YEAR = SECONDS_PER_YEAR / 3
ELECTED, REWARDED = 27, 127  # those who produce the blocks, and those who are paid for their votes
PAGES = 5  # of 200 transactions, to find the rewards already claimed
PAUSE = 1.1  # in seconds: without a key, TronGrid blocks us if we read two pages within the same second


def _read(method, **params):
    return call("POST", f"{URL}/wallet/{method}", json={**params, "visible": True})


def account(address):
    """TRX locked, votes cast and rewards not claimed yet."""
    c = _read("getaccount", address=address)
    energy = c.get("account_resource", {})
    # The energy lent to someone else comes from TRX that stay locked, and still vote
    frozen = sum(b.get("amount", 0) for b in c.get("frozenV2", [])) + sum(
        [c.get("delegated_frozenV2_balance_for_bandwidth", 0), energy.get("delegated_frozenV2_balance_for_energy", 0)])
    votes = {v["vote_address"]: v["vote_count"] for v in c.get("votes", [])}
    return {
        "stake": max(frozen / SUN, sum(votes.values())),
        "votes": votes,
        "claimable": _read("getReward", address=address).get("reward", 0) / SUN,
    }


def withdrawals(address, since):
    """(date, amount) pairs of the rewards already claimed."""
    result, tail = [], {}
    for _ in range(PAGES):
        time.sleep(PAUSE)
        page = call("GET", f"{URL}/v1/accounts/{address}/transactions", params={
            "limit": 200, "only_from": "true", "only_confirmed": "true", "min_timestamp": int(since * 1000), **tail})
        for t in page["data"]:
            if t.get("withdraw_amount"):
                result.append((t["block_timestamp"] // 1000, t["withdraw_amount"] / SUN))
        if "fingerprint" not in page["meta"]:
            break
        tail = {"fingerprint": page["meta"]["fingerprint"]}
    return sorted(result)


def representatives(addresses=None, count=0):
    """{address: {name, commission, apy, total}} for these candidates, or for the first ones of the ranking."""
    rules = {r["key"]: r.get("value", 0) for r in _read("getchainparameters")["chainParameter"]}
    time.sleep(PAUSE)  # this list counts as a page: right after another one, it is refused
    candidates = sorted(call("GET", f"{URL}/wallet/listwitnesses", params={"visible": "true"})["witnesses"],
                        key=lambda c: c.get("voteCount", 0), reverse=True)
    all_votes = sum(c.get("voteCount", 0) for c in candidates[:REWARDED])
    result = {}
    for rank, c in enumerate(candidates):
        votes = c.get("voteCount", 0)
        if not votes or (c["address"] not in addresses if addresses is not None else rank >= count):
            continue
        commission = _read("getBrokerage", address=c["address"])["brokerage"] / 100
        per_vote = rules["getWitness127PayPerBlock"] / all_votes if rank < REWARDED else 0
        if rank < ELECTED:  # they produce one block out of 27
            per_vote += rules["getWitnessPayPerBlock"] / ELECTED / votes
        result[c["address"]] = {
            "name": urlsplit(c.get("url", "")).hostname or c.get("url") or None,
            "commission": commission,
            "apy": per_vote / SUN * BLOCKS_PER_YEAR * (1 - commission),
            "total": votes,
        }
    return result


STRX = "TU3kjFuhtEo42tsCBtfYUAZxoqQ4yuSLQ5"  # JustLend's staking token


def strx(days):
    """What an sTRX was worth a few days ago, what it is worth now, and the TRX entrusted.

    The contract only tells its value of the moment. But each past deposit is written in the
    blockchain: TRX given / sTRX received, that is the rate at that instant.
    """
    def event(name, **params):
        time.sleep(PAUSE)
        return call("GET", f"{URL}/v1/contracts/{STRX}/events",
                    params={"event_name": name, "limit": 1, **params})["data"][0]

    def rate(deposit):
        trx, strx = int(deposit["result"]["trxAmount"]) / SUN, int(deposit["result"]["strxAmount"]) / 1e18
        return deposit["block_timestamp"] // 1000, trx / strx
    previous = event("Deposit", order_by="block_timestamp,asc", min_timestamp=int((time.time() - days * 86400) * 1000))
    total = event("UpdateTotalUnderlying")["result"]["newTotalUnderlying"]
    return [rate(previous), rate(event("Deposit"))], int(total) / SUN


def one_year_ago():
    return time.time() - SECONDS_PER_YEAR
