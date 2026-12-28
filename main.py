"""Starts the site, or runs a simple sync with: python main.py --sync"""
import argparse
import os
import socket
import threading
import webbrowser

import requests
import uvicorn

from staking import database, sync

ADDRESS = "127.0.0.1"  # the site stays invisible from other machines


def port_in_use(port):
    with socket.socket() as held:
        held.settimeout(0.5)  # otherwise Windows insists for 2 seconds on a free port
        return held.connect_ex((ADDRESS, port)) == 0


def is_our_site(url):
    try:
        return "wallets" in requests.get(f"{url}/api/state", timeout=5).json()
    except (requests.RequestException, ValueError):
        return False


def open_site(url):
    """Opens your dashboard, or the home page if you don't track any address yet."""
    already_tracking = database.read("SELECT id FROM wallets LIMIT 1")
    webbrowser.open(f"{url}/tracker.html" if already_tracking else url)


def main():
    options = argparse.ArgumentParser(description="Stakelith: what your staking really earns")
    options.add_argument("--sync", action="store_true", help="save today's data without opening the site")
    options.add_argument("--port", type=int, default=8000)
    choice = options.parse_args()

    database.prepare()
    if choice.sync:
        errors = sync.sync()
        for error in errors:
            print("Error:", error)
        print("Sync done." if not errors else "Sync incomplete.")
        raise SystemExit(1 if errors else 0)

    url = f"http://{ADDRESS}:{choice.port}"
    if port_in_use(choice.port):
        if is_our_site(url):
            print(f"The site is already running on {url}, opening it in the browser.")
            open_site(url)
            return
        raise SystemExit(f"Port {choice.port} is taken by another program. "
                         f"Try: python main.py --port {choice.port + 1}")

    print(f"Site open on {url}")
    print("Keep this window open: closing it stops the site (so does Ctrl+C).")
    threading.Timer(1.5, open_site, [url]).start()
    uvicorn.run("staking.api:app", host=ADDRESS, port=choice.port, log_level="warning")
    # We don't wait for the end of a running sync: what has been read is already saved
    os._exit(0)


if __name__ == "__main__":
    main()
