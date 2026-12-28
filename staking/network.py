"""Shared HTTP calls: we slow down and try again when a free server holds us back."""
import threading
import time

import requests

ATTEMPTS = 4  # for a failure
THROTTLED_ATTEMPTS = 10  # for a 429 error: waiting is enough

_local = threading.local()
_resume_times = {}  # {server: time from which we can call it again}


class NetworkError(Exception):
    """The remote service gave no usable answer."""


class NotFound(NetworkError):
    """The service answers, but does not know what we are asking for (404)."""


def _session():
    """Keeps the connection open: the servers also limit the number of connections."""
    if not hasattr(_local, "session"):
        _local.session = requests.Session()
    return _local.session


def call(method, url, optional=False, **options):
    """Returns the JSON answer. For an optional piece of information, we insist less."""
    name = url.split("/")[2]
    failures = throttled = 0
    max_failures, max_throttled = (2, 2) if optional else (ATTEMPTS, THROTTLED_ATTEMPTS)
    while failures < max_failures and throttled < max_throttled:
        # If another reader has just been throttled, we wait too
        time.sleep(max(0, _resume_times.get(name, 0) - time.monotonic()))
        try:
            response = _session().request(method, url, timeout=60, **options)
        except requests.RequestException as error:
            reason = type(error).__name__
        else:
            if response.status_code == 404:
                raise NotFound(f"{name} can’t find this address")
            if response.status_code == 429:
                throttled += 1
                reason = "too many requests, try again in a few minutes"
                advice = response.headers.get("Retry-After", "")
                delay = min(int(advice), 60) if advice.isdigit() else 10
                _resume_times[name] = time.monotonic() + delay
                continue
            if response.ok:
                try:
                    return response.json()
                except ValueError:
                    reason = "unreadable answer"
            else:
                reason = f"error {response.status_code}"
                if response.status_code < 500:
                    break  # a refused request will be refused again next time
        failures += 1
        if failures < max_failures:
            time.sleep(2 ** failures)
    raise NetworkError(f"{name} isn’t responding properly ({reason})")
