"""Reading the tokens that earn something on Ethereum: in ETH, in BTC and in dollars.

Lido, Rocket Pool or Aave give a token in exchange for a deposit. Their contract can tell how much a
token is worth: this rate goes up with the rewards, so all we have to do is read it.
"""
import json
from pathlib import Path

from .network import NetworkError, call

# The first one answers without counting, but only knows the present. The second one keeps the whole past of
# the blockchain, and accepts 60 questions per minute.
PRESENT = "https://ethereum-rpc.publicnode.com"
ARCHIVE = "https://eth.api.pocket.network"
QUESTIONS_PER_BATCH = 30
BLOCKS_PER_DAY = 86400 // 12

# A contract function is called by the first 4 bytes of the hash of its name
BALANCE_OF = "0x70a08231"  # balanceOf(address)
TOTAL_SUPPLY = "0x18160ddd"  # totalSupply()

# Multicall is a public contract: we hand it a list of questions, it asks them all and returns the answers
# together. Ten tokens therefore cost the server only one question.
MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11"
AGGREGATE = "0x82ad56cb"  # aggregate3((address,bool,bytes)[])
DATE = (MULTICALL, "0x0f28c97d")  # getCurrentBlockTimestamp()

# The tokens we track, in a file that the published site reads too. For each one:
# - "shares": the function that counts the shares, when the token is always worth 1 and its number is what
#   grows (stETH, Aave). The shares themselves don't move;
# - "rate": the function that tells how much a token (or a share) is worth, and in which contract.
TOKENS = json.loads((Path(__file__).parent.parent / "site" / "engine" / "tokens.json").read_text(encoding="utf-8"))


def _rate_question(token):
    t = TOKENS[token]
    argument = t["rate"].get("argument")
    return t["rate"].get("contract", t["contract"]), t["rate"]["selector"] + (argument.rjust(64, "0") if argument else "")


def balances(address, networks):
    """{token: quantity} for each known token that represents ETH, BTC or dollars."""
    tokens = {name: t for name, t in TOKENS.items() if t["network"] in networks}
    owner = address.lower().removeprefix("0x").rjust(64, "0")
    numbers = _read_now([(t["contract"], t.get("shares", BALANCE_OF) + owner) for t in tokens.values()])
    return {name: n / 10**t.get("decimals", 18) for (name, t), n in zip(tokens.items(), numbers)}


def totals(tokens):
    """{token: number of tokens in circulation}."""
    numbers = _read_now([(TOKENS[t]["contract"], TOTAL_SUPPLY) for t in tokens])
    return {t: n / 10**TOKENS[t].get("decimals", 18) for t, n in zip(tokens, numbers)}


def current_rates(tokens):
    """{token: (date, rate)}: what a token is worth, in ETH, in BTC or in dollars."""
    date, *numbers = _read_now([DATE, *map(_rate_question, tokens)])
    return {t: (date, _rate(t, n)) for t, n in zip(tokens, numbers)}


def rate_history(tokens, days):
    """{token: [(date, rate), ...]} for each requested number of days back."""
    [last] = _send([("eth_blockNumber", [])], [PRESENT, ARCHIVE])
    blocks = [hex(int(last, 16) - n * BLOCKS_PER_DAY) for n in sorted(days, reverse=True)]
    result = {t: [] for t in tokens}
    for response in _read([DATE, *map(_rate_question, tokens)], blocks, [ARCHIVE]):
        if not response:
            continue
        date, *numbers = response
        for token, n in zip(tokens, numbers):
            if n:  # the contract may not have existed yet
                result[token].append((date, _rate(token, n)))
    return result


def _rate(token, number):
    return number / 10**TOKENS[token]["rate"].get("decimals", 18)


# --- Talking to the server ----------------------------------------------------------

def _read_now(questions):
    [numbers] = _read(questions, ["latest"], [PRESENT, ARCHIVE])
    if not numbers or None in numbers:
        raise NetworkError("Ethereum didn’t answer every question")
    return numbers


def _read(questions, blocks, servers):
    """Asks the same questions at several moments of the past: one list of numbers per block."""
    request = {"to": MULTICALL, "data": _pack(questions)}
    responses = []
    for i in range(0, len(blocks), QUESTIONS_PER_BATCH):
        responses += _send([("eth_call", [request, block]) for block in blocks[i:i + QUESTIONS_PER_BATCH]], servers)
    return [_unpack(r) if r else None for r in responses]


def _send(requests, servers):
    """Sends [(method, parameters), ...] to the first server that answers. None stands for a missing answer."""
    batch = [{"jsonrpc": "2.0", "id": i, "method": method, "params": params}
             for i, (method, params) in enumerate(requests)]
    for server in servers:
        try:
            responses = call("POST", server, optional=server != servers[-1], json=batch)
        except NetworkError:
            if server == servers[-1]:
                raise
            continue
        if isinstance(responses, dict):
            responses = [responses]  # a single question sometimes comes back without its list
        by_id = {r.get("id"): r.get("result") for r in responses}
        if any(by_id.values()):
            return [by_id.get(i) for i in range(len(batch))]
    raise NetworkError("Ethereum refuses the request")


# A contract reads and answers in words of 32 bytes, which is 64 hexadecimal digits. Data of variable length
# is stored further away, and a word tells at what distance.

def _word(number):
    return f"{number:064x}"


def _pack(questions):
    """Writes [(contract, data), ...] the way Multicall expects them."""
    records = []
    for contract, data in questions:
        raw = data.removeprefix("0x")
        content = raw + "0" * (-len(raw) % 64)
        # contract, "carry on even if this question fails", distance of the data, their length
        records.append(contract[2:].lower().rjust(64, "0") + _word(1) + _word(96) + _word(len(raw) // 2) + content)
    offsets, place = "", 32 * len(records)
    for record in records:
        offsets += _word(place)
        place += len(record) // 2
    return AGGREGATE + _word(32) + _word(len(records)) + offsets + "".join(records)


def _unpack(text):
    """Reads the answer of Multicall: one number per question, or None for those that failed."""
    words = [int(text[i:i + 64], 16) for i in range(2, len(text), 64)]
    numbers = []
    for distance in words[2:2 + words[1]]:
        success, _, length, *content = words[2 + distance // 32:][:4]
        numbers.append(_positive(content[0]) if success and length >= 32 else None)
    return numbers


def _positive(word):
    """A debt is a negative number, whose first bit is 1. It counts as zero: it is not a deposit."""
    return 0 if word >> 255 else word
