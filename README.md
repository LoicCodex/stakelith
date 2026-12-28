# Stakelith

What your **SOL**, **GRAM** (formerly Toncoin), **ETH**, **BTC**, **TRX** and **HYPE** staking really earns, along with the dollars you lend, read straight from the blockchain.

Many apps show an advertised yield. Stakelith measures the one you actually receive. All it asks for is a public address. It keeps everything in your browser, and it can neither sign nor send anything.

**[Track an address](https://loiccodex.github.io/stakelith/)** · [See the demo](https://loiccodex.github.io/stakelith/tracker.html?demo)

[![The home page of Stakelith](docs/home.jpg)](https://loiccodex.github.io/stakelith/)

## What it does

- **All your staking at a glance**: a counter that moves live, a 3D core sample of rock where each layer is one of your addresses, then a month of earnings
- **Seven families of crypto**: Solana, TON, Ethereum, Bitcoin, TRON, Hyperliquid and stablecoins on loan (Aave, Sky, Ethena…). A `0x` address is looked up everywhere at once
- **Your earnings** as curves, from 7 days to a year, and as a CSV file for your spreadsheet
- **The real yield**, once SOL inflation is taken out
- **Solana validators ranked** in five ways: yield, SOL delegated, number of users, risk versus return, and ROI with the MEV bonus
- **40 platforms compared** on what they pay, not on what they advertise: Jito, Marinade, Tonstakers, Lido, Aave, Sky, JustLend…
- **A simulation** from 1 to 20 years: compound interest, cost of the commission, monthly deposits, and the same amount placed in another crypto
- **Your currency**: the dollar, the pound, the yen… about 150 in all, at the rates published by the central banks
- **Amounts you can hide** in one click, to share a screenshot
- **Six languages** (English, French, Spanish, German, Italian, Portuguese), following your browser, with a light and a dark mode

![The dashboard, with made-up wallets](docs/tracker.jpg)

## Installation (optional)

The published site is enough. The program installed on your computer goes back a year in your Solana rewards instead of ten days, and keeps the history in a file of your own.

You need [Python](https://www.python.org/downloads/) 3.11 or later. In PowerShell:

```powershell
git clone https://github.com/LoicCodex/stakelith
cd stakelith
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python main.py
```

On macOS or Linux, replace `.venv\Scripts\python` with `.venv/bin/python`.

The site opens at http://127.0.0.1:8000 and runs as long as the PowerShell window stays open. Paste your public address into the field on the home page, then click “Track”. To see the result without an address, open http://127.0.0.1:8000/tracker.html?demo.

| Command | Effect |
|---|---|
| `python main.py` | opens the site, and reads the blockchain again if the last sync is more than an hour old |
| `python main.py --sync` | reads the blockchain without opening the site |
| `python main.py --port 8001` | uses another port |
| `python tracker.py` | prints the latest Solana rewards in the terminal |
| `python tracker_ton.py` | prints the value of your tsTON in the terminal |

## Privacy

- The site **never** asks for a recovery phrase or a private key.
- On the published site, your addresses and your history stay in your browser. There is no server behind it. In the installed version, everything is in `data/staking.db`, which Git ignores.
- The site loads nothing from elsewhere: no font, no script, no visitor statistics.
- To read your rewards, your address is sent to the public servers of its blockchain. The list is on the Sources page.

## The maths

**Compound yield.** If an epoch earns the rate `r` and there are `n` epochs per year:

```
yield = (1 + r)^n − 1
```

**Real yield.** The network creates new SOL, which dilutes the existing ones:

```
real yield = (1 + yield) / (1 + inflation) − 1
```

**Staking tokens.** With liquid staking, the number of tokens does not change: their value goes up. If it grows like `e^(k·t)`, its logarithm is a straight line of slope `k`, found with the least squares method.

**Validators.** Since the Alpenglow update (October 2026), the vote credits of a validator are the lamports earned for its depositors:

```
net rate = credits / stake × (1 − commission)
```

Checked on 16 validators at epoch 1125: less than 1% away from the rewards really paid. The Docs page of the site also explains the cautious yield, the risk rating and the survey of users.

![The platforms compared](docs/platforms.jpg)

## The code

| File | Role |
|---|---|
| `staking/solana.py`, `ton.py`, `ethereum.py`, `bitcoin.py`, `tron.py`, `hyperliquid.py`, `prices.py` | read the blockchains, the prices and the exchange rates |
| `staking/platforms.py` | catalog of the platforms, and measurement of their yields |
| `staking/network.py` | HTTP calls, with another try when a server holds us back |
| `staking/calculations.py` | the maths, without any network call |
| `staking/database.py` | SQLite history |
| `staking/sync.py`, `portfolio.py` | full sync, then preparation of the data for the site |
| `staking/api.py` | FastAPI API, documented at `/docs` |
| `site/money.js` | converts the amounts into the chosen currency, and writes them |
| `site/menu.js` | the small lists with their search: currencies, languages, other cryptos |
| `site/engine/` | the same work, done by the browser on the published site. `tests/test_engine.py` checks that both give the same figures |
| `site/` | the site, in HTML, CSS and JavaScript, without any library; `core-sample.js` draws the 3D with WebGL |
| `demo.py` | builds the demo wallets, measures the platforms and the validators |

The whole site is written in English. `site/languages/` holds one file per translation: each English sentence is followed by its translated version. After changing a text, change it in these files too: the tests tell which ones need work. To add a language, create its file, then add it to `boot.js` and to `LOCALES` (`language.js`).

To run the tests:

```powershell
.venv\Scripts\python -m pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest
```

## Limits

- Solana: direct staking with a validator. Tokens such as JitoSOL are compared, but not tracked yet.
- Solana, on the published site: the history starts ten days before your first visit, then grows each time you come back.
- TRON: JustLend's sTRX token is compared, but not tracked yet.
- Bitcoin: Babylon pays in BABY, another token. Stakelith shows the locked BTC, not these rewards.
- Past earnings are converted at the current price, not at the price of the day.
- Future yields are estimates, not promises. Nothing here is investment advice.

## License

[MIT](LICENSE). The Special Gothic font is under the SIL OFL license. Stakelith is not affiliated with any of the platforms mentioned.
