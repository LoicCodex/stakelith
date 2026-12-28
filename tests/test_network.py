import pytest
import requests

from staking import network


class Response:
    def __init__(self, code, content=None, headers=None):
        self.status_code, self.content, self.headers = code, content, headers or {}
        self.ok = code < 400

    def json(self):
        if self.content is None:
            raise ValueError("not JSON")
        return self.content


@pytest.fixture
def server(monkeypatch):
    """Gives the answers one after the other and counts the calls."""
    def install(*responses):
        queue, calls = list(responses), []

        def answer(session, method, url, **options):
            calls.append(url)
            response = queue.pop(0)
            if isinstance(response, Exception):
                raise response
            return response
        monkeypatch.setattr(network.requests.Session, "request", answer)
        return calls
    return install


def test_tries_again_when_the_server_throttles(server):
    calls = server(Response(429, headers={"Retry-After": "1"}), requests.ConnectionError(), Response(200, {"ok": 1}))
    assert network.call("GET", "https://example.org/x") == {"ok": 1}
    assert len(calls) == 3


def test_a_throttle_makes_every_reader_wait(server, monkeypatch):
    """The server says to wait 10 s: the next call waits too, even if it comes from elsewhere."""
    clock = [0.0]
    monkeypatch.setattr(network.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(network.time, "sleep", lambda s: clock.__setitem__(0, clock[0] + s))
    throttled = Response(429, headers={"Retry-After": "10"})
    server(throttled, throttled, Response(200, {"ok": 1}))
    assert network.call("GET", "https://example.org/x") == {"ok": 1}
    assert clock[0] == 20

    network._resume_times["example.org"] = 35
    server(Response(200, {"ok": 2}))
    network.call("GET", "https://example.org/y")
    assert clock[0] == 35


def test_bears_more_throttles_than_failures(server):
    server(*[Response(429)] * (network.ATTEMPTS + 2), Response(200, {"ok": 1}))
    assert network.call("GET", "https://example.org/x") == {"ok": 1}
    calls = server(*[Response(429)] * network.THROTTLED_ATTEMPTS)
    with pytest.raises(network.NetworkError, match="too many requests"):
        network.call("GET", "https://example.org/x")
    assert len(calls) == network.THROTTLED_ATTEMPTS


def test_gives_up_after_several_failures(server):
    calls = server(*[Response(503)] * network.ATTEMPTS)
    with pytest.raises(network.NetworkError, match="example.org.*503"):
        network.call("GET", "https://example.org/x")
    assert len(calls) == network.ATTEMPTS


def test_does_not_insist_on_a_refused_request(server):
    calls = server(Response(400))
    with pytest.raises(network.NetworkError):
        network.call("GET", "https://example.org/x")
    assert len(calls) == 1


def test_unknown_address(server):
    server(Response(404))
    with pytest.raises(network.NotFound):
        network.call("GET", "https://example.org/x")


def test_unreadable_answer(server):
    server(*[Response(200)] * network.ATTEMPTS)
    with pytest.raises(network.NetworkError, match="unreadable"):
        network.call("GET", "https://example.org/x")
