"""The maths of the project. No network call here: everything can be tested by hand.

Rates are fractions: 0.05 means 5%.
"""
from math import exp, log, sqrt
from statistics import mean, median, pstdev

SECONDS_PER_YEAR = 365.25 * 24 * 3600
LAMPORTS = 1e9  # 1 SOL = 1 billion lamports
MINIMUM_STAKE = 100_000  # in SOL: below that, the yield depends too much on luck


def compound_apy(rate, periods_per_year):
    """(1 + r)^n - 1: we earn interest on the interest."""
    return (1 + rate) ** periods_per_year - 1


def real_apy(apy, inflation):
    """Yield once the dilution due to the new coins is taken out."""
    return (1 + apy) / (1 + inflation) - 1


def measured_apy(points):
    """Annual yield of a rate that grows, from (date, rate) pairs.

    If rate(t) = rate(0) * e^(k*t), then ln(rate) is a straight line of slope k. We find k with the
    least squares method.
    """
    if len(points) < 2:
        return None
    start = points[0][0]
    x = [(date - start) / SECONDS_PER_YEAR for date, _ in points]
    y = [log(rate) for _, rate in points]
    mx, my = sum(x) / len(x), sum(y) / len(y)
    variance = sum((a - mx) ** 2 for a in x)
    if variance == 0:
        return None
    slope = sum((a - mx) * (b - my) for a, b in zip(x, y)) / variance
    return exp(slope) - 1


# --- Comparing Solana validators --------------------------------------------------

COLUMNS = ("commission", "stake", "apy", "irregularity", "cautious", "risk", "reasons",
           "users", "roi")
SMALL_VALIDATOR = 200_000  # in SOL: easier for its operator to abandon
MINIMUM_BLOCKS = 40  # below that, a single missed block would make a huge percentage


def gross_rate(v, epoch):
    """Rate earned by a validator during an epoch, before commission.

    Since Alpenglow (October 2026), the vote credits of a validator are the lamports earned for its
    depositors: credits / stake gives the rate.
    """
    stake = v.get("stakes", {}).get(str(epoch), v["stake"])
    return v["credits"].get(str(epoch), 0) / (stake * LAMPORTS) if stake else 0


def is_comparable(v, epoch, progress, median_rate):
    """Leaves out the validators whose estimated rate would not be reliable.

    We divide the credits of the past epoch by today's stake. If the stake moved a lot in between,
    the result is wrong. It shows: the pace of the current epoch no longer looks like that of the
    past epoch.
    """
    rate = gross_rate(v, epoch)
    if not v["active"] or v["stake"] < MINIMUM_STAKE or not rate:
        return False
    if v["commission"] >= 1:
        return False  # it keeps everything: it is a private validator
    if rate > 1.15 * median_rate:
        return False
    if progress < 0.1:
        return True  # the epoch has just started, too early to compare the paces
    return abs(gross_rate(v, epoch + 1) / progress / rate - 1) < 0.1


def compare_validators(data, measures, epochs_per_year, details):
    """Measures each comparable validator, from the best yield to the worst.

    `measures` gives the rates really received with yours: {address: {epoch: rate}}. `details`
    contains the MEV bonus and the survey of users.
    """
    epoch = data["epoch"]
    large = [v for v in data["list"] if v["active"] and v["stake"] >= MINIMUM_STAKE]
    median_rate = median(gross_rate(v, epoch) for v in large) if large else 0
    biggest = _biggest(data["list"])
    ranked = []
    for v in data["list"]:
        received = measures.get(v["address"], {})
        if not received and not is_comparable(v, epoch, data["progress"], median_rate):
            continue
        rates = [received.get(e) or gross_rate(v, e) * (1 - v["commission"])
                for e in sorted(map(int, v["credits"])) if e <= epoch
                if e in received or 0 < gross_rate(v, e) <= 1.15 * median_rate]
        average = mean(rates)
        # Luck makes rewards vary. Over n epochs, it shifts the average by at most 2 standard deviations /
        # sqrt(n), 19 times out of 20: the cautious yield takes that margin out.
        deviation = pstdev(rates) if len(rates) > 1 else average
        bonus = details["bonus"].get(v["address"], 0)
        sampled = details["users"].get(v["address"], 0)
        risk, reasons = _risk(v, deviation / average, v["address"] in biggest)
        ranked.append({
            **v,
            "apy": compound_apy(average, epochs_per_year),
            "irregularity": deviation / average,
            "cautious": compound_apy(max(0, average - 2 * deviation / sqrt(len(rates))), epochs_per_year),
            "risk": risk,
            "reasons": reasons,
            "users": round(sampled / details["sample"]) if details["sample"] else None,
            "roi": compound_apy(average + bonus, epochs_per_year) if details["bonus"] else None,
        })
    return sorted(ranked, key=lambda v: v["apy"], reverse=True)


def _biggest(validators):
    """The biggest validators, which together hold a third of the stake.

    If they all stopped at once, they could block Solana.
    """
    rest = sum(v["stake"] for v in validators) / 3
    addresses = set()
    for v in sorted(validators, key=lambda v: v["stake"], reverse=True):
        if rest <= 0:
            break
        addresses.add(v["address"])
        rest -= v["stake"]
    return addresses


def _risk(v, irregularity, dominant):
    """Risk rating, with its reasons. Each criterion adds 1 to 3 points."""
    expected, missed = v["blocks"]
    missed_share = missed / expected if expected >= MINIMUM_BLOCKS else 0
    criteria = [
        ("irregular rewards", 3 if irregularity > .15 else 2 if irregularity > .06 else irregularity > .03),
        ("missed blocks", 2 if missed_share > .02 else missed_share > .005),
        ("small validator", v["stake"] < SMALL_VALIDATOR),
        ("very high weight in the network", dominant),
    ]
    points = sum(int(p) for _, p in criteria)
    level = "low" if points == 0 else "medium" if points <= 2 else "high"
    return level, [name for name, p in criteria if p]
