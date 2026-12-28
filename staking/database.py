"""Local history, in an SQLite file."""
import json
import os
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path

FOLDER = Path(__file__).resolve().parent.parent
FILE = Path(os.environ.get("STAKING_DB", FOLDER / "data" / "staking.db"))
VERSION = 3

SCHEMA = """
CREATE TABLE IF NOT EXISTS wallets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    network TEXT NOT NULL,
    address TEXT NOT NULL,
    name TEXT NOT NULL,
    deposit REAL,
    synced INTEGER NOT NULL DEFAULT 0,
    UNIQUE (network, address)
);
CREATE TABLE IF NOT EXISTS accounts (
    wallet_id INTEGER NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    validator TEXT NOT NULL,
    stake REAL NOT NULL,
    end_epoch TEXT NOT NULL,
    PRIMARY KEY (wallet_id, address)
);
CREATE TABLE IF NOT EXISTS rewards (
    wallet_id INTEGER NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    account TEXT NOT NULL,
    epoch INTEGER NOT NULL,
    date INTEGER,
    amount REAL NOT NULL,
    balance_after REAL NOT NULL,
    PRIMARY KEY (wallet_id, account, epoch)
);
-- Liquid staking: the number of tokens (tsTON, rETH...) and the value of a token, day by day
CREATE TABLE IF NOT EXISTS balances (
    wallet_id INTEGER NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    token TEXT NOT NULL,
    day TEXT NOT NULL,
    balance REAL NOT NULL,
    PRIMARY KEY (wallet_id, token, day)
);
CREATE TABLE IF NOT EXISTS rates (
    token TEXT NOT NULL,
    day TEXT NOT NULL,
    date INTEGER NOT NULL,
    rate REAL NOT NULL,
    PRIMARY KEY (token, day)
);
CREATE TABLE IF NOT EXISTS info (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    date INTEGER NOT NULL
);
"""

# Version 2 held the same data under French names
FROM_VERSION_2 = """
INSERT INTO wallets SELECT id, reseau, adresse, nom, depot, lu FROM portefeuilles;
INSERT INTO accounts SELECT portefeuille_id, adresse, validateur, stake, epoch_fin FROM comptes;
INSERT INTO rewards SELECT portefeuille_id, compte, epoch, date, montant, solde_apres FROM recompenses;
INSERT INTO balances SELECT portefeuille_id, jeton, jour, solde FROM soldes;
INSERT INTO rates SELECT jeton, jour, date, taux FROM taux;
INSERT INTO info SELECT cle, valeur, date FROM infos;
DROP TABLE infos;
DROP TABLE taux;
DROP TABLE soldes;
DROP TABLE recompenses;
DROP TABLE comptes;
DROP TABLE portefeuilles;
"""
NEW_NAMES = {
    "releve": "sync", "erreurs": "errors", "prix": "prices", "ordre": "order", "a_reclamer": "claimable",
    "validateurs": "validators", "details_validateurs": "validator_details", "liste": "list", "adresse": "address",
    "nom": "name", "actif": "active", "blocs": "blocks", "utilisateurs": "users", "sondage": "sample",
    "avancement": "progress", "duree": "duration", "debut": "start", "fin": "end", "epochs_par_an": "epochs_per_year",
    "plateformes": "platforms", "mesures": "measures", "rendement": "apy", "annonce": "advertised",
    "annonces": "advertised", "jours": "days",
}


def _rename(value):
    """The same data, under its new names."""
    if isinstance(value, dict):
        return {NEW_NAMES.get(key, key): _rename(v) for key, v in value.items()}
    return [_rename(v) for v in value] if isinstance(value, list) else value


@contextmanager
def connection():
    """Opens the database, saves if all goes well, cancels otherwise."""
    FILE.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(FILE, timeout=30)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    try:
        with db:
            yield db
    finally:
        db.close()


def prepare():
    """Creates the tables, or upgrades an older database without losing anything."""
    old_file = FILE.parent.parent / "donnees" / "staking.db"  # where version 2 kept everything
    if old_file.exists() and not FILE.exists():
        FILE.parent.mkdir(exist_ok=True)
        with closing(sqlite3.connect(old_file)) as old, closing(sqlite3.connect(FILE)) as new:
            old.backup(new)  # the old file stays there, as a backup
    with connection() as db:
        version = db.execute("PRAGMA user_version").fetchone()[0]
    if version >= VERSION:
        return
    db = sqlite3.connect(FILE, timeout=30, isolation_level=None)
    try:
        db.executescript(f"BEGIN; {SCHEMA} {FROM_VERSION_2 if version == 2 else ''}")
        for key, value in db.execute("SELECT key, value FROM info").fetchall():
            db.execute("UPDATE info SET key = ?, value = ? WHERE key = ?",
                       (NEW_NAMES.get(key, key), json.dumps(_rename(json.loads(value))), key))
        db.execute(f"PRAGMA user_version = {VERSION}")
        db.execute("COMMIT")
    finally:
        db.close()  # if something fails, nothing is saved


def read(query, params=()):
    with connection() as db:
        return [dict(line) for line in db.execute(query, params)]


def write(query, params=()):
    with connection() as db:
        return db.execute(query, params)


def save_info(key, value):
    write(
        "INSERT OR REPLACE INTO info VALUES (?, ?, ?)",
        (key, json.dumps(value), int(time.time())),
    )


def read_info(key, fallback=None):
    lines = read("SELECT value FROM info WHERE key = ?", (key,))
    return json.loads(lines[0]["value"]) if lines else fallback
