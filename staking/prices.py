"""Prices of the cryptos in euros, and exchange rates to show them in any other currency."""
from .network import call

URL = "https://api.coingecko.com/api/v3/simple/price"
IDS = {"SOL": "solana", "GRAM": "the-open-network", "ETH": "ethereum", "BTC": "bitcoin",
       "TRX": "tron", "HYPE": "hyperliquid", "USD": "usd-coin"}  # USDC is worth one dollar
RATES_URL = "https://api.frankfurter.dev/v2"  # gathers what the central banks publish every day


def in_euros():
    data = call("GET", URL, params={
        "ids": ",".join(IDS.values()), "vs_currencies": "eur",
    })
    return {currency: data[name]["eur"] for currency, name in IDS.items()}


def exchange_rates():
    """{currency: what one euro is worth}, for each currency in use in the world."""
    # The service also knows gold, bitcoin or the unit of the IMF (XDR): nobody pays with them
    in_use = {c["iso_code"] for c in call("GET", f"{RATES_URL}/currencies")
              if c["type"] == "currency" and c["iso_numeric"] and c["iso_code"] != "XDR"}
    rates = call("GET", f"{RATES_URL}/rates", params={"base": "EUR"})
    return {r["quote"]: r["rate"] for r in rates if r["quote"] in in_use}
