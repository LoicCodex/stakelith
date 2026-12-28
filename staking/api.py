"""API and site, served by FastAPI on your computer only."""
import mimetypes
import re
import sqlite3
import threading
import time
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import database, ethereum, hyperliquid, platforms, portfolio, sync
from .network import NetworkError

ETHEREUM = re.compile(r"0x[0-9a-fA-F]{40}")
FORMATS = {
    "auto": ETHEREUM,  # a 0x address works on four networks: we look everywhere
    "solana": re.compile(r"[1-9A-HJ-NP-Za-km-z]{32,44}"),
    "ton": re.compile(r"[A-Za-z0-9_-]{48}|-?[01]:[0-9a-fA-F]{64}"),
    "ethereum": ETHEREUM,
    "dollars": ETHEREUM,
    "hyperliquid": ETHEREUM,
    "tron": re.compile(r"T[1-9A-HJ-NP-Za-km-z]{33}"),
    "bitcoin": re.compile(r"0x[0-9a-fA-F]{40}|bc1[02-9ac-hj-np-z]{39,59}"),
}
NAMES = {"solana": "Solana", "ton": "TON", "ethereum": "Ethereum", "bitcoin": "Bitcoin", "dollars": "Stablecoins",
         "tron": "TRON", "hyperliquid": "Hyperliquid"}
MAX_AGE = 3600  # at startup, we sync if the last one is more than an hour old

# Some versions of Windows announce .js files as plain text, and the browser refuses them
mimetypes.add_type("text/javascript", ".js")


class NewWallet(BaseModel):
    network: Literal["auto", "solana", "ton", "ethereum", "bitcoin", "dollars", "tron", "hyperliquid"]
    address: str = Field(max_length=100)
    name: str = Field(default="", max_length=40)
    deposit: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    place: int | None = Field(default=None, ge=0)  # only to put a removed wallet back


class Site(StaticFiles):
    """Asks the browser to check every file again: your changes show up right away."""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache"
        return response


def start_sync():
    threading.Thread(target=sync.sync, daemon=True).start()


@asynccontextmanager
async def startup(_app):
    database.prepare()
    last = database.read_info("sync", {"date": 0, "errors": []})
    run_again = last["errors"] or time.time() - last["date"] > MAX_AGE
    if run_again and database.read("SELECT id FROM wallets LIMIT 1"):
        start_sync()
    yield


app = FastAPI(title="Stakelith", lifespan=startup)
# Refuses outside web pages that would pass themselves off as this site
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])


@app.get("/api/state")
def read_state():
    return portfolio.state()


@app.get("/api/validators")
def read_validators():
    return portfolio.comparison()


@app.get("/api/platforms")
def read_platforms():
    platforms.refresh()
    return platforms.state()


@app.post("/api/wallets", status_code=201)
def add(w: NewWallet):
    address = w.address.strip()
    if not FORMATS[w.network].fullmatch(address):
        raise HTTPException(422, "This address doesn’t have the right format. Paste your public address, "
                                 "never your recovery phrase.")
    added = []
    for network in _find_networks(address) if w.network == "auto" else [w.network]:
        try:
            added.append(database.write(
                "INSERT INTO wallets (network, address, name, deposit) VALUES (?, ?, ?, ?)",
                (network, address, w.name.strip() or NAMES[network], w.deposit or None)).lastrowid)
        except sqlite3.IntegrityError:
            pass
    if not added:
        raise HTTPException(409, "You’re already tracking this address.")
    if w.place is not None:
        order = [x["id"] for x in portfolio.wallets() if x["id"] not in added]
        reorder(order[:w.place] + added + order[w.place:])
    start_sync()
    return {"added": added}


def _find_networks(address):
    """The networks where this 0x address holds something. If we find nothing, we track it on Ethereum."""
    found = []
    try:
        balances = ethereum.balances(address, sync.ON_ETHEREUM)
        found = [n for n in sync.ON_ETHEREUM
                 if any(b for t, b in balances.items() if ethereum.TOKENS[t]["network"] == n)]
        if hyperliquid.delegations(address):
            found.append("hyperliquid")
    except NetworkError:
        pass
    return found or ["ethereum"]


@app.put("/api/wallets")
def reorder(order: list[int]):
    """Keeps the order of the wallets, chosen by dragging them on the site."""
    database.save_info("order", order)
    return {"order": order}


@app.delete("/api/wallets/{wallet_id}")
def remove(wallet_id: int):
    """Returns the removed wallet and its place, so that the site can offer to put it back."""
    for place, w in enumerate(portfolio.wallets()):
        if w["id"] == wallet_id:
            database.write("DELETE FROM wallets WHERE id = ?", (wallet_id,))
            return {**{key: w[key] for key in ("network", "address", "name", "deposit")}, "place": place}
    raise HTTPException(404, "This wallet is no longer tracked.")


@app.post("/api/sync", status_code=202)
def request_sync():
    start_sync()
    return {"started": True}


app.mount("/", Site(directory=database.FOLDER / "site", html=True))
