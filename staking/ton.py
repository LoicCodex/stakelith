"""Reading liquid staking on TON with TonAPI.

Since June 2026, the currency of the TON network is called Gram (GRAM). Before that, it was Toncoin:
1 Toncoin became 1 Gram, in the same wallets.
"""
import time

from .network import NotFound, call

URL = "https://tonapi.io/v2"
POOL = "EQCkWxfyhAkim3g2DjKQQg8T5P4g-Q1-K_jErGcDJZ4i-vqR"  # Tonstakers
TOKENS = {
    "tsTON": "EQC98_qAmNEptUtPc7W6xdHh_ZHrBUFpw5Ft_IzNU20QAJav",  # Tonstakers
    "stGRAM": "EQDNhy-nxYFgUqzfUzImBEP67JqsyMIcyk2S5_RwNNEYku0k",  # bemo
    "hGRAM": "EQDPdq8xjAhytYqfGSX8KcFWIReCufsB9Wdg0pLlYSO_h76w",  # Hipo
}
DAY = 86400


def read(path, params=None):
    return call("GET", URL + path, params=params)


def balances(address):
    """{token: quantity} for each known liquid staking token."""
    result = {}
    for token, contract in TOKENS.items():
        try:
            result[token] = int(read(f"/accounts/{address}/jettons/{contract}")["balance"]) / 1e9
        except NotFound:
            result[token] = 0.0  # this address has never had this token
    return result


def current_rate(token):
    """Value of a token, in GRAM."""
    data = read("/rates", {"tokens": TOKENS[token], "currencies": "ton"})
    return list(data["rates"].values())[0]["prices"]["TON"]


def rate_history(token):
    """(date, rate) pairs over a year, from the oldest to the most recent: one point per day over 90 days."""
    end = int(time.time())
    points = {}
    for days, count in ((365, 200), (90, 90)):
        data = read("/rates/chart", {
            "token": TOKENS[token], "currency": "ton",
            "start_date": end - days * DAY, "end_date": end, "points_count": count,
        })
        points.update((int(date), rate) for date, rate in data["points"])
    return sorted(points.items())


def pool_apy():
    """Annual yield advertised by Tonstakers (0.12 for 12%)."""
    return read(f"/staking/pool/{POOL}")["pool"]["apy"] / 100


def tokens_issued(token):
    return int(read(f"/jettons/{TOKENS[token]}")["total_supply"]) / 1e9


def pools():
    """Total staked and advertised yield per family of verified pools: {family: {...}}."""
    families = {}
    for p in read("/staking/pools")["pools"]:
        if p["verified"]:
            families.setdefault(p["implementation"], []).append(p)
    return {name: {"total": sum(p["total_amount"] for p in entries) / 1e9,
                   "apy": max(p["apy"] for p in entries) / 100} for name, entries in families.items()}
