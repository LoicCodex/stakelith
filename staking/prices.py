"""Prices of the currencies in euros."""
from .network import call

URL = "https://api.coingecko.com/api/v3/simple/price"
IDS = {"SOL": "solana", "GRAM": "the-open-network", "ETH": "ethereum", "BTC": "bitcoin",
                 "TRX": "tron", "HYPE": "hyperliquid", "USD": "usd-coin"}  # USDC is worth one dollar


def in_euros():
    data = call("GET", URL, params={
        "ids": ",".join(IDS.values()), "vs_currencies": "eur",
    })
    return {currency: data[name]["eur"] for currency, name in IDS.items()}
