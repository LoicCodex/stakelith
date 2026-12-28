"""The sync: reading the blockchains and saving what we find there."""
import sqlite3
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from functools import partial

from . import bitcoin, database, ethereum, hyperliquid, prices, solana, ton, tron
from .network import NetworkError

RECENT_EPOCHS = 30  # read first, to show a month of rewards right away
FIRST_EPOCHS = 340  # about a year
EPOCHS_PER_BATCH = 100
DAY = 86400
ON_ETHEREUM = ("ethereum", "bitcoin", "dollars")  # a 0x address keeps its tokens in ETH, BTC and dollars there
FROM_SOLANA = "wallet_id IN (SELECT id FROM wallets WHERE network = 'solana')"
SAMPLED_BYTES = [7, 39, 71, 103, 135, 167, 199, 231]  # 8 out of 256, which is 1 wallet out of 32

_lock = threading.Lock()
_run_again = threading.Event()
_step = {"message": ""}


def sync():
    """Runs a full sync and returns the list of errors.

    If a sync is already running, we ask it to start again (an address may just have been added) and
    return None.
    """
    _run_again.set()
    while _run_again.is_set():
        if not _lock.acquire(blocking=False):
            return None
        try:
            _run_again.clear()
            errors = _sync_everything()
        finally:
            _step["message"] = ""
            _lock.release()
    return errors


def running():
    return _lock.locked()


def step():
    return _step["message"]


def _sync_everything():
    """Your wallets first, all at the same time, then the comparisons, which can wait."""
    by_network = {}
    for w in database.read("SELECT * FROM wallets ORDER BY id"):
        in_tokens = w["network"] in ON_ETHEREUM and w["address"].startswith("0x")
        by_network.setdefault("tokens" if in_tokens else w["network"], []).append(w)

    # The price server often makes us wait: the sync moves on without it
    parallel = ThreadPoolExecutor(1)
    euro_prices = parallel.submit(_attempt, ("Euro prices", lambda: database.save_info("prices", prices.in_euros())))
    parallel.shutdown(wait=False)

    urgent, ranking, following = [], [], []
    if "solana" in by_network:
        urgent.append(("Solana", partial(_sync_solana, by_network["solana"])))
        ranking.append(("Solana", _sync_validators))
        following += [("Solana", _sync_history), ("Solana", _sync_details)]
    for network, name, action in (("ton", "TON", _sync_ton), ("tokens", "Ethereum", _sync_tokens),
                                  ("bitcoin", "Bitcoin", _sync_bitcoin), ("tron", "TRON", _sync_tron),
                                  ("hyperliquid", "Hyperliquid", _sync_hyperliquid)):
        if network in by_network:
            urgent.append((name, partial(action, by_network[network])))

    errors = []
    for message, tasks in (("Reading your wallets", urgent),
                           ("Comparing validators", ranking),
                           ("Reading the history", following)):
        if _run_again.is_set():
            break
        if not tasks:
            continue
        _step["message"] = message
        with ThreadPoolExecutor(len(tasks)) as workers:
            errors += [e for e in workers.map(_attempt, tasks) if e and e not in errors]
        database.save_info("sync", {"date": int(time.time()), "errors": errors})

    _step["message"] = "Waiting for the euro price"
    while not euro_prices.done() and not _run_again.wait(.1):
        pass
    if euro_prices.done() and euro_prices.result():
        errors.append(euro_prices.result())
        database.save_info("sync", {"date": int(time.time()), "errors": errors})
    return errors


def _attempt(task):
    """Runs a task. One failure must not prevent the others from finishing."""
    name, action = task
    try:
        action()
    except NetworkError as error:
        return f"{name}: {error}"
    except sqlite3.IntegrityError:
        _run_again.set()  # a wallet was removed while being read: we start again without it
    except (AttributeError, LookupError, TypeError, ValueError) as error:
        return f"{name}: unexpected answer ({error!r})"
    return None


def day(date):
    return datetime.fromtimestamp(date).date().isoformat()


# --- Solana -------------------------------------------------------------------

def _sync_network():
    network = solana.network_state()
    network["start"] = time.time() - network["progress"] * network["duration"]
    network["end"] = network["start"] + network["duration"]
    database.save_info("solana", network)


def _sync_solana(wallets):
    _sync_network()
    for w in wallets:
        _sync_accounts(w)
    _sync_rewards(RECENT_EPOCHS)


def _sync_accounts(w):
    # An account already tracked in another wallet must not count twice
    elsewhere = {a["address"] for a in database.read(
        "SELECT address FROM accounts WHERE wallet_id != ?", (w["id"],))}
    accounts = [a for a in solana.stake_accounts(w["address"]) if a["address"] not in elsewhere]
    with database.connection() as db:
        db.execute("DELETE FROM accounts WHERE wallet_id = ?", (w["id"],))
        db.executemany(
            "INSERT INTO accounts VALUES (?, ?, ?, ?, ?)",
            [(w["id"], a["address"], a["validator"], a["stake"], str(a["end_epoch"])) for a in accounts],
        )
        db.execute("UPDATE wallets SET synced = 1 WHERE id = ?", (w["id"],))


def _sync_rewards(count):
    """Reads what is missing among the latest epochs, from the most recent to the oldest."""
    network = database.read_info("solana")
    if not network:
        raise NetworkError("the current epoch is unknown")
    owner = {a["address"]: a["wallet_id"] for a in database.read(f"SELECT * FROM accounts WHERE {FROM_SOLANA}")}
    already_read = {(r["account"], r["epoch"]) for r in database.read(
        f"SELECT account, epoch FROM rewards WHERE {FROM_SOLANA}")}
    latest = network["epoch"] - 1
    to_read = {}
    for epoch in range(latest, max(-1, latest - count), -1):
        missing = [a for a in owner if (a, epoch) not in already_read]
        if missing:
            to_read[epoch] = missing

    epochs = list(to_read)
    for start in range(0, len(epochs), EPOCHS_PER_BATCH):
        if _run_again.is_set():
            return  # what has been read is kept, the next run will finish
        batch = {epoch: to_read[epoch] for epoch in epochs[start:start + EPOCHS_PER_BATCH]}
        results = solana.rewards(batch)
        readable = {e: r for e, r in results.items() if not isinstance(r, NetworkError)}
        _save(readable, owner, network)
        for r in results.values():
            if isinstance(r, NetworkError):
                raise r


def _sync_history():
    """Goes back a year, or further if a gap remains after a long absence."""
    latest = database.read_info("solana", {"epoch": 0})["epoch"] - 1
    oldest = database.read(f"SELECT MIN(epoch) AS epoch FROM rewards WHERE {FROM_SOLANA}")[0]["epoch"]
    _sync_rewards(max(FIRST_EPOCHS, latest - (oldest or latest) + 1))


def _save(results, owner, network):
    dates = _payment_dates(results, network)
    lines = []
    for epoch, by_account in results.items():
        for account, r in by_account.items():
            if r:
                lines.append((owner[account], account, epoch, dates[epoch],
                              r["amount"] / solana.LAMPORTS, r["postBalance"] / solana.LAMPORTS))
            elif epoch < network["epoch"] - 1:
                # Nothing for this epoch: we note it so as not to ask again. For the very last one, the
                # payment may still arrive.
                lines.append((owner[account], account, epoch, None, 0, 0))
    with database.connection() as db:
        db.executemany("INSERT OR REPLACE INTO rewards VALUES (?, ?, ?, ?, ?, ?)", lines)


def _payment_dates(results, network):
    """{epoch: date}. Everyone is paid at the same time, give or take a few minutes."""
    slots = {epoch: r["effectiveSlot"] for epoch, by_account in results.items() for r in by_account.values() if r}
    try:
        dates = solana.slot_dates(list(slots.values()))
    except NetworkError:
        dates = [None] * len(slots)
    # Without an exact date, we estimate it: the payment arrives at the start of the next epoch
    return {epoch: date or int(network["start"] - (network["epoch"] - epoch - 1) * network["duration"])
            for epoch, date in zip(slots, dates)}


def sync_ranking():
    """The Solana network and its validators, without reading any wallet: this is what the published site shows."""
    _sync_network()
    _sync_validators()
    _sync_details()


def _sync_validators():
    data = solana.validators()
    _date_stakes(data)
    database.save_info("validators", {**data, "date": int(time.time())})


def _sync_details():
    """The bonus and the number of users move little: one reading per epoch is enough."""
    epoch = database.read_info("validators", {}).get("epoch")
    if epoch is None or database.read_info("validator_details", {}).get("epoch") == epoch:
        return
    users = Counter()
    for byte in SAMPLED_BYTES:
        users.update({v: len(wallets) for v, wallets in solana.sample(byte).items()})
    try:
        bonus = solana.mev_bonus(epoch)
    except NetworkError:
        bonus = {}  # without Jito, the ranking keeps its other columns
    database.save_info("validator_details", {
        "epoch": epoch, "bonus": bonus, "users": users, "sample": len(SAMPLED_BYTES) / 256})


def _date_stakes(data):
    """Notes the stake of each validator, epoch by epoch.

    The server only gives the stake of the moment. By keeping the one of the past epochs, we then
    divide the rewards of an epoch by the right stake.
    """
    known = {v["address"]: v.get("stakes", {}) for v in database.read_info("validators", {"list": []})["list"]}
    for v in data["list"]:
        stakes = {**known.get(v["address"], {}), str(data["epoch"] + 1): v["stake"]}
        v["stakes"] = {epoch: stake for epoch, stake in stakes.items() if epoch in v["credits"]}


# --- Tokens that earn something: TON, Ethereum, Bitcoin and dollars -----------------

def _sync_ton(wallets):
    for token in _sync_balances(wallets, lambda w: ton.balances(w["address"])):
        save_rates(token, [*ton.rate_history(token), (int(time.time()), ton.current_rate(token))])
    database.save_info("advertised", {"tsTON": ton.pool_apy()})


def _sync_bitcoin(wallets):
    """A bc1 address may have staked with Babylon."""
    _sync_balances(wallets, lambda w: {bitcoin.TOKEN: bitcoin.stake(w["address"])})


def _sync_tokens(wallets):
    """The tokens on Ethereum. The past is read only once for all of them, because the server counts the questions."""
    owned = _sync_balances(wallets, lambda w: ethereum.balances(w["address"], [w["network"]]))
    if not owned:
        return
    for token, point in ethereum.current_rates(owned).items():
        save_rates(token, [point])
    missing = _days_to_read(owned)
    if missing:
        for token, points in ethereum.rate_history(owned, missing).items():
            save_rates(token, points)


def _days_to_read(tokens):
    """The past days whose rate is missing: every day of the last month, then one in fourteen over a year.

    The server accepts 60 questions per minute: we never ask again for what we already know.
    """
    now = time.time()
    dates = [[r["date"] for r in database.read("SELECT date FROM rates WHERE token = ?", (token,))] for token in tokens]

    def is_missing(days, margin):
        wanted = now - days * DAY
        return any(all(abs(d - wanted) > margin * DAY for d in known) for known in dates)
    return [n for n in range(1, 31) if is_missing(n, .6)] + [n for n in range(43, 366, 14) if is_missing(n, 7)]


def _sync_balances(wallets, read_balances):
    """Saves the balances of the day and returns the tokens really owned."""
    today, owned = day(time.time()), set()
    for w in wallets:
        balances = read_balances(w)
        owned.update(token for token, balance in balances.items() if balance)
        with database.connection() as db:
            db.executemany("INSERT OR REPLACE INTO balances VALUES (?, ?, ?, ?)",
                          [(w["id"], token, today, balance) for token, balance in balances.items()])
            db.execute("UPDATE wallets SET synced = 1 WHERE id = ?", (w["id"],))
    return sorted(owned)


def save_rates(token, points):
    with database.connection() as db:
        db.executemany("INSERT OR REPLACE INTO rates VALUES (?, ?, ?, ?)",
                      [(token, day(date), date, rate) for date, rate in points if rate > 0])


# --- TRON and Hyperliquid: rewards are paid to the account, like on Solana -------------

def _sync_tron(wallets):
    claimable, votes = database.read_info("claimable", {}), set()
    for w in wallets:
        account = tron.account(w["address"])
        known = database.read("SELECT MAX(date) AS date FROM rewards WHERE wallet_id = ?", (w["id"],))
        gains = tron.withdrawals(w["address"], (known[0]["date"] or tron.one_year_ago() - 1) + 1)
        not_voting = account["stake"] - sum(account["votes"].values())
        # A TRX locked without voting earns nothing: it has its own line
        lines = {**account["votes"], **({"": not_voting} if not_voting >= 1 else {})}
        save_delegation(w, lines, [(date, amount, account["stake"]) for date, amount in gains])
        claimable[str(w["id"])] = account["claimable"]
        votes.update(account["votes"])
    database.save_info("claimable", claimable)
    if votes:
        database.save_info("tron", tron.representatives(votes))


def _sync_hyperliquid(wallets):
    for w in wallets:
        delegated = hyperliquid.delegations(w["address"])
        save_delegation(w, delegated, hyperliquid.rewards(w["address"], sum(delegated.values())))
    database.save_info("hyperliquid", hyperliquid.validators())


def save_delegation(w, by_validator, gains):
    """Stores the amounts entrusted to each validator and the rewards. Here, the date of a reward serves as its
    epoch.
    """
    with database.connection() as db:
        db.execute("DELETE FROM accounts WHERE wallet_id = ?", (w["id"],))
        db.executemany("INSERT INTO accounts VALUES (?, ?, ?, ?, ?)",
                      [(w["id"], v, v, stake, solana.NEVER) for v, stake in by_validator.items()])
        db.executemany("INSERT OR REPLACE INTO rewards VALUES (?, '', ?, ?, ?, ?)",
                      [(w["id"], date, date, amount, before + amount) for date, amount, before in gains])
        db.execute("UPDATE wallets SET synced = 1 WHERE id = ?", (w["id"],))
