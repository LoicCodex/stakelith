"""Before each test: an empty database, and no way out to the real network."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from staking import database, network  # noqa: E402


@pytest.fixture(autouse=True)
def isolation(tmp_path, monkeypatch):
    """Empty database for each test, and no call to the real network."""
    monkeypatch.setattr(database, "FILE", tmp_path / "test.db")
    database.prepare()

    def forbidden(*args, **options):
        raise AssertionError(f"network call during a test: {args}")
    monkeypatch.setattr(network.requests.Session, "request", forbidden)
    monkeypatch.setattr(network, "_resume_times", {})
    monkeypatch.setattr(network.time, "sleep", lambda seconds: None)
