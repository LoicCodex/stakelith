"""Reading BTC staking with Babylon.

Bitcoin has no staking. Babylon works around it: your BTC stay on Bitcoin, locked by a contract in
your name, and serve as collateral for other blockchains. The reward is paid in BABY, another token:
your number of BTC does not grow.
"""
from .network import NotFound, call

URL = "https://staking-api.babylonlabs.io"
SATOSHIS = 1e8  # 1 BTC = 100 million satoshis
TOKEN = "BTC"  # no token is created: these are the real BTC, simply locked


def read(path, **params):
    return call("GET", URL + path, params=params)["data"]


def statistics():
    """Total BTC staked and advertised annual yield, paid in BABY."""
    s = read("/v2/stats")
    return {"total": s["total_active_tvl"] / SATOSHIS, "apy": s["btc_staking_apr"]}


def stake(address):
    """BTC currently staked by a Bitcoin address."""
    try:
        keys = read("/v1/staker/pubkey-lookup", address=address)
    except NotFound:
        return 0.0
    if not keys.get(address):
        return 0.0  # this address has never used Babylon
    return read("/v2/staker/stats", staker_pk_hex=keys[address])["active_tvl"] / SATOSHIS
