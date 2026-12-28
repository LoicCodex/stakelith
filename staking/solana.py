"""Reading staking on the Solana blockchain."""
import base64
import struct
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from math import ceil

from .calculations import LAMPORTS, SECONDS_PER_YEAR
from .network import NetworkError, call

URL = "https://api.mainnet-beta.solana.com"
JITO_URL = "https://kobe.mainnet.jito.network/api/v1/validators"
STAKE_PROGRAM = "Stake11111111111111111111111111111111111111"
CONFIG_PROGRAM = "Config1111111111111111111111111111111111111"

ADDRESSES_PER_REQUEST = 32  # the server refuses to read more at once
PARALLEL_REQUESTS = 3
_workers = ThreadPoolExecutor(PARALLEL_REQUESTS)

# A stake account is a sequence of bytes. From the 44th one, it holds the address of the owner (32 bytes), a
# lockup, then the validator.
OWNER_BYTE = 44
VALIDATOR_BYTE = 124
NEVER = str(2**64 - 1)  # the end epoch of an account that has not been withdrawn: the largest number possible


def rpc_calls(requests):
    """Asks several questions at once: [(method, parameters), ...].

    The public server limits the number of requests (5 per 10 seconds for the rewards), but one
    request can hold 100 questions. That is what makes it possible to read a month of history in a
    few seconds instead of several minutes.

    Returns, in the same order, one result or one NetworkError per question.
    """
    size = max(10, min(100, ceil(len(requests) / PARALLEL_REQUESTS)))
    batches = [requests[i:i + size] for i in range(0, len(requests), size)]
    return [result for results in _workers.map(_send, batches) for result in results]


def _send(requests):
    batch = [{"jsonrpc": "2.0", "id": i, "method": method, "params": params}
             for i, (method, params) in enumerate(requests)]
    responses = call("POST", URL, json=batch)
    if isinstance(responses, dict):  # the whole batch is refused
        raise NetworkError(f"Solana refuses the request: {responses.get('error', {}).get('message')}")
    results = [NetworkError("Solana didn’t answer one request")] * len(batch)
    for r in responses:
        results[r["id"]] = r["result"] if "result" in r else NetworkError(
            f"Solana refuses {batch[r['id']]['method']}: {r['error'].get('message')}")
    return results


def rpc_call(method, params=None):
    [result] = rpc_calls([(method, params or [])])
    if isinstance(result, NetworkError):
        raise result
    return result


def _read_account(address, account):
    """Keeps what is useful in a stake account, or None if it is not delegated."""
    data = account["data"]
    if not isinstance(data, dict):
        return None
    stake = data["parsed"]["info"].get("stake")
    if not stake:
        return None
    delegation = stake["delegation"]
    return {
        "address": address,
        "validator": delegation["voter"],
        "stake": int(delegation["stake"]) / LAMPORTS,
        "end_epoch": int(delegation["deactivationEpoch"]),
    }


def stake_accounts(address):
    """Delegated accounts of a wallet, or the stake account itself."""
    account_filter = {"memcmp": {"offset": OWNER_BYTE, "bytes": address}}
    options = {"encoding": "jsonParsed", "filters": [account_filter]}
    found = [
        _read_account(a["pubkey"], a["account"])
        for a in rpc_call("getProgramAccounts", [STAKE_PROGRAM, options])
    ]
    if not found:
        account = rpc_call("getAccountInfo", [address, {"encoding": "jsonParsed"}])["value"]
        if account and account["owner"] == STAKE_PROGRAM:
            found = [_read_account(address, account)]
    return [a for a in found if a]


def rewards(accounts_by_epoch):
    """Rewards of several epochs at once, from {epoch: [accounts]}.

    Returns {epoch: {account: reward or None}}. An epoch that the server fails to read holds its
    NetworkError instead.
    """
    pieces = [(epoch, accounts[i:i + ADDRESSES_PER_REQUEST])
              for epoch, accounts in accounts_by_epoch.items()
              for i in range(0, len(accounts), ADDRESSES_PER_REQUEST)]
    responses = rpc_calls([("getInflationReward", [accounts, {"epoch": epoch}]) for epoch, accounts in pieces])
    result = {epoch: {} for epoch in accounts_by_epoch}
    for (epoch, accounts), response in zip(pieces, responses):
        if isinstance(response, NetworkError):
            result[epoch] = response
        elif isinstance(result[epoch], dict):
            result[epoch].update(zip(accounts, response))
    return result


def slot_dates(slots):
    """Date of each slot (a slot is a page of the blockchain), or None."""
    if not slots:
        return []
    return [d if isinstance(d, int) else None for d in rpc_calls([("getBlockTime", [s]) for s in slots])]


def network_state():
    """Progress of the current epoch, speed of the network and inflation."""
    responses = rpc_calls([("getEpochInfo", []), ("getRecentPerformanceSamples", [60]), ("getInflationRate", [])])
    for r in responses:
        if isinstance(r, NetworkError):
            raise r
    info, measures, inflation = responses
    seconds = sum(m["samplePeriodSecs"] for m in measures) / sum(m["numSlots"] for m in measures)
    return {
        "epoch": info["epoch"],
        "progress": info["slotIndex"] / info["slotsInEpoch"],
        "duration": info["slotsInEpoch"] * seconds,
        "epochs_per_year": SECONDS_PER_YEAR / (info["slotsInEpoch"] * seconds),
        "inflation": inflation["total"],
    }


# --- Validators ---------------------------------------------------------------

def validator_names():
    """Names published by the validators themselves: {identity: name}."""
    names = {}
    for a in rpc_call("getProgramAccounts", [CONFIG_PROGRAM, {"encoding": "jsonParsed"}]):
        data = a["account"]["data"]
        if not isinstance(data, dict) or data["parsed"].get("type") != "validatorInfo":
            continue
        info = data["parsed"]["info"]
        # The first key gives the type of the account, the second one the validator. Without a signature,
        # anyone could take someone else's name.
        if len(info["keys"]) > 1 and info["keys"][1]["signer"]:
            name = str(info["configData"].get("name", "")).strip()
            if name:
                names[info["keys"][1]["pubkey"]] = name[:40]
    return names


def _commission(vote):
    basis_points = vote.get("inflationRewardsCommissionBps")
    return basis_points / 10_000 if basis_points is not None else (vote.get("commission") or 0) / 100


def validators():
    """Commission, stake, vote credits and missed blocks of each validator."""
    info, votes, blocks = rpc_calls([("getEpochInfo", []), ("getVoteAccounts", []), ("getBlockProduction", [])])
    for r in (info, votes):
        if isinstance(r, NetworkError):
            raise r
    # The names and the missed blocks are nice to have, not a necessity
    production = {} if isinstance(blocks, NetworkError) else blocks["value"]["byIdentity"]
    try:
        names = validator_names()
    except NetworkError:
        names = {}

    entries = []
    for active, group in ((True, votes["current"]), (False, votes["delinquent"])):
        for v in group:
            expected, produced = production.get(v["nodePubkey"], (0, 0))
            entries.append({
                "address": v["votePubkey"],
                "name": names.get(v["nodePubkey"]),
                "commission": _commission(v),
                "stake": v["activatedStake"] / LAMPORTS,
                "credits": {str(epoch): end - start for epoch, end, start in v["epochCredits"]},
                "blocks": [expected, expected - produced],  # expected, missed
                "active": active,
            })
    return {
        "epoch": info["epoch"] - 1,
        "progress": info["slotIndex"] / info["slotsInEpoch"],
        "list": entries,
    }


def mev_bonus(epoch):
    """Bonus paid to depositors on top of the rewards: {validator: rate for the epoch}.

    The MEV is what traders pay to get their transactions placed where they want. Jito collects it
    and passes part of it on, commission already taken out.
    """
    data = call("POST", JITO_URL, optional=True, json={"epoch": epoch})
    return {
        v["vote_account"]: ((v.get("mev_rewards") or 0) + (v.get("priority_fee_rewards") or 0)) / v["active_stake"]
        for v in data["validators"] if v.get("active_stake")
    }


# --- Survey: how many users per validator? ------------------------------------

def sample(first_byte):
    """{validator: wallets that delegate to it}, over a sample.

    Reading the million stake accounts would be too heavy. We only read the wallets whose address
    starts with a given byte, which is 1 in 256: since addresses are drawn at random, the sample is
    representative.
    """
    options = {
        "encoding": "base64",
        "dataSlice": {"offset": OWNER_BYTE, "length": VALIDATOR_BYTE + 32 - OWNER_BYTE},
        "filters": [
            {"memcmp": {"offset": 0, "bytes": to_base58(b"\x02\x00\x00\x00")}},  # delegated accounts
            {"memcmp": {"offset": OWNER_BYTE, "bytes": to_base58(bytes([first_byte]))}},
        ],
    }
    owners = defaultdict(set)  # a set: a wallet with 3 accounts counts once
    for a in rpc_call("getProgramAccounts", [STAKE_PROGRAM, options]):
        raw = base64.b64decode(a["account"]["data"][0])
        owners[raw[-32:]].add(raw[:32])
    return {to_base58(validator): w for validator, w in owners.items()}


BASE58_DIGITS = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def to_base58(raw):
    """Writes bytes as a Solana address. 0, O, I and l are missing, too easy to mix up."""
    number, text = int.from_bytes(raw, "big"), ""
    while number:
        number, rest = divmod(number, 58)
        text = BASE58_DIGITS[rest] + text
    zeros = len(raw) - len(raw.lstrip(b"\x00"))
    return "1" * zeros + text


# --- Liquid staking pools -------------------------------------------------------

def liquid_pools(addresses):
    """Value of the token of each pool, now and at the previous epoch."""
    accounts = rpc_call("getMultipleAccounts", [addresses, {"encoding": "base64"}])["value"]
    return {address: _read_pool(base64.b64decode(a["data"][0]))
            for address, a in zip(addresses, accounts) if a}


def _read_pool(raw):
    """Reads a "stake pool" account.

    The fields follow one another without a separator. An optional field starts with a byte: 0 if it
    is empty, something else if it is filled.
    """
    position = 258

    def integers(count):
        nonlocal position
        values = struct.unpack_from(f"<{count}Q", raw, position)
        position += 8 * count
        return values

    def optional(size):
        nonlocal position
        position += 1 + (size if raw[position] else 0)

    total, tokens, _epoch = integers(3)
    position += 48  # lockup
    divisor, fee = integers(2)
    optional(16)  # fee of the next epoch
    optional(32), optional(32)  # preferred validators
    position += 32  # stake deposit and withdrawal fees
    optional(16)
    position += 1
    optional(32)
    position += 17  # SOL deposit fee
    optional(32)
    position += 16  # SOL withdrawal fee
    optional(16)
    tokens_before, total_before = integers(2)
    return {
        "total": total / LAMPORTS,
        "rate": total / tokens,
        "rate_before": total_before / tokens_before if tokens_before else None,
        "fee": fee / divisor if divisor else 0,
    }
