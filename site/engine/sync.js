// The sync: reading the blockchains and storing what we find there in the browser.
import * as database from "./database.js";
import * as bitcoin from "./bitcoin.js";
import { day } from "./calculations.js";
import * as ethereum from "./ethereum.js";
import * as hyperliquid from "./hyperliquid.js";
import { euroPrices } from "./prices.js";
import { NetworkError } from "./network.js";
import * as solana from "./solana.js";
import * as ton from "./ton.js";
import * as tron from "./tron.js";

const DAY = 86400;
export const ON_ETHEREUM = ["ethereum", "bitcoin", "dollars"]; // a 0x address keeps its tokens in ETH, BTC and dollars there

const now = () => Date.now() / 1000;
let running = false, runAgain = false, step = "";

export const progress = () => ({ running, step });
export const wallets = async () => (await database.readAll("wallet")).sort((a, b) => a.id - b.id);
export const drawerOf = (w) => `wallet ${w.id}`;

/** Runs a full sync. If there is already one, it will start again: an address may just have been added. */
export async function sync() {
  runAgain = true;
  if (running) return;
  running = true;
  try {
    // Only one tab at a time: the others wait for their turn instead of asking for everything twice
    await alone(async () => {
      while (runAgain) {
        runAgain = false;
        await syncEverything();
      }
    });
  } finally {
    running = false;
    step = "";
  }
}

const alone = (action) => (navigator.locks ? navigator.locks.request("stakelith-sync", action) : action());

/** Reads all your wallets at the same time. */
async function syncEverything() {
  const byNetwork = Map.groupBy(await wallets(),
    (w) => (ON_ETHEREUM.includes(w.network) && w.address.startsWith("0x") ? "tokens" : w.network));
  // The price server often makes us wait: the sync moves on without it
  const prices = attempt("Euro prices", async () => database.save("prices", await euroPrices()));

  const tasks = [["solana", "Solana", syncSolana], ["ton", "TON", syncTon], ["tokens", "Ethereum", syncTokens],
    ["bitcoin", "Bitcoin", syncBitcoin], ["tron", "TRON", syncTron],
    ["hyperliquid", "Hyperliquid", syncHyperliquid]].filter(([network]) => byNetwork.has(network))
    .map(([network, name, action]) => attempt(name, () => action(byNetwork.get(network))));
  step = "Reading your wallets";
  const errors = (await Promise.all(tasks)).filter(Boolean);
  const saveReport = () => database.save("sync", { date: Math.floor(now()), errors });
  await saveReport();
  step = "Waiting for the euro price";
  const error = await prices;
  if (error) errors.push(error);
  await saveReport();
}

/** Runs a task. One failure must not prevent the others from finishing. */
async function attempt(name, action) {
  try {
    await action();
    return null;
  } catch (error) {
    if (error instanceof NetworkError) return `${name}: ${error.message}`;
    console.error(error);
    return `${name}: unexpected answer (${error.message})`;
  }
}

// --- Solana -------------------------------------------------------------------

async function syncSolana(list) {
  await database.save("solana", await solana.networkState());
  await Promise.all(list.map(syncAccounts));
  await syncRewards();
}

async function syncAccounts(w) {
  const found = await solana.stakeAccounts(w.address);
  // An account already tracked in another wallet must not count twice
  const elsewhere = new Set((await wallets()).filter((q) => q.id !== w.id).flatMap((q) => q.accounts.map((a) => a.address)));
  const accounts = found.filter((a) => !elsewhere.has(a.address));
  await database.update(drawerOf(w), (previous) => ({ ...previous, accounts, synced: true }));
}

/** Reads the missing rewards, among the epochs the server still keeps. */
async function syncRewards() {
  const network = await database.read("solana");
  const list = (await wallets()).filter((w) => w.network === "solana");
  const alreadyRead = new Set(list.flatMap((w) => w.rewards.map((r) => `${r.account} ${r.epoch}`)));
  const accounts = list.flatMap((w) => w.accounts);
  await Promise.all(Array.from({ length: solana.KEPT_EPOCHS }, async (_, n) => {
    const epoch = network.epoch - 1 - n;
    // An account is paid from the epoch after its deposit to the one of its withdrawal
    const missing = accounts.filter((a) => epoch > a.startEpoch && epoch <= a.endEpoch && !alreadyRead.has(`${a.address} ${epoch}`));
    const found = await solana.rewards(epoch, missing.map((a) => a.address));
    // Without an exact date, we estimate it: the payment arrives at the start of the next epoch
    const estimate = Math.floor(network.start - n * network.duration);
    for (const w of list) {
      const fresh = w.accounts.filter((a) => found.has(a.address)).map(({ address: account }) => {
        const { date, amount, balance } = found.get(account);
        return { account, epoch, date: date ?? estimate, amount, balance };
      });
      if (fresh.length) await database.update(drawerOf(w), (previous) => ({ ...previous, rewards: [...previous.rewards, ...fresh] }));
    }
  }));
}

// --- Tokens that earn something: TON, Ethereum, Bitcoin and dollars -----------------

async function syncTon(list) {
  for (const token of await syncBalances(list, (w) => ton.balances(w.address))) {
    await saveRates(token, [...await ton.rateHistory(token), [Math.floor(now()), await ton.currentRate(token)]]);
  }
  await database.save("advertised", { tsTON: await ton.poolApy() });
}

/** A bc1 address may have staked with Babylon. */
const syncBitcoin = (list) => syncBalances(list, async (w) => ({ [bitcoin.TOKEN]: await bitcoin.stake(w.address) }));

/** The tokens on Ethereum. The past is read only once for all of them, because the server counts the questions. */
async function syncTokens(list) {
  const owned = await syncBalances(list, (w) => ethereum.balances(w.address, [w.network]));
  if (!owned.length) return;
  for (const [token, point] of Object.entries(await ethereum.currentRates(owned))) await saveRates(token, [point]);
  const missing = await daysToRead(owned);
  if (!missing.length) return;
  for (const [token, points] of Object.entries(await ethereum.rateHistory(owned, missing))) await saveRates(token, points);
}

/**
 * The past days whose rate is missing: every day of the last month, then one in fourteen over a year.
 * The server accepts 60 questions per minute: we never ask again for what we already know.
 */
async function daysToRead(tokens) {
  const known = await Promise.all(tokens.map(async (token) => Object.values(await database.read(`rate ${token}`, {})).map(([date]) => date)));
  const isMissing = (days, margin) => known.some((dates) =>
    dates.every((d) => Math.abs(d - (now() - days * DAY)) > margin * DAY));
  const every = (start, end, step) => Array.from({ length: Math.ceil((end - start) / step) }, (_, i) => start + i * step);
  return [...every(1, 31, 1).filter((n) => isMissing(n, .6)), ...every(43, 366, 14).filter((n) => isMissing(n, 7))];
}

/** Stores the balances of the day and returns the tokens really owned. */
async function syncBalances(list, readBalances) {
  const owned = new Set();
  for (const w of list) {
    const balances = await readBalances(w);
    for (const [token, balance] of Object.entries(balances)) if (balance) owned.add(token);
    await database.update(drawerOf(w), (previous) => {
      const next = { ...previous.balances };
      for (const [token, balance] of Object.entries(balances)) next[token] = { ...next[token], [day(now())]: balance };
      return { ...previous, balances: next, synced: true };
    });
  }
  return [...owned].sort();
}

/** Only one rate per day: the last one read. The [date, rate] pairs are stored by day. */
async function saveRates(token, points) {
  const saved = await database.read(`rate ${token}`, {});
  for (const [date, rate] of points) if (rate > 0) saved[day(date)] = [date, rate];
  await database.save(`rate ${token}`, saved);
}

// --- TRON and Hyperliquid: rewards are paid to the account, like on Solana -------------

async function syncTron(list) {
  const votes = new Set();
  for (const w of list) {
    const account = await tron.account(w.address);
    const gains = await tron.withdrawals(w.address, (w.rewards.at(-1)?.date ?? tron.oneYearAgo() - 1) + 1);
    const notVoting = account.stake - Object.values(account.votes).reduce((total, v) => total + v, 0);
    // A TRX locked without voting earns nothing: it has its own line
    const byValidator = notVoting >= 1 ? { ...account.votes, "": notVoting } : account.votes;
    await saveDelegation(w, byValidator, gains.map(([date, amount]) => [date, amount, account.stake]), { claimable: account.claimable });
    for (const address of Object.keys(account.votes)) votes.add(address);
  }
  if (votes.size) await database.save("tron", await tron.representatives([...votes]));
}

async function syncHyperliquid(list) {
  for (const w of list) {
    const delegated = await hyperliquid.delegations(w.address);
    const stake = Object.values(delegated).reduce((total, amount) => total + amount, 0);
    await saveDelegation(w, delegated, await hyperliquid.rewards(w.address, stake));
  }
  await database.save("hyperliquid", await hyperliquid.validators());
}

/** Stores the amounts entrusted to each validator and the rewards. A date already known is replaced. */
function saveDelegation(w, byValidator, gains, rest = {}) {
  const accounts = Object.entries(byValidator).map(([validator, stake]) => ({ address: validator, validator, stake }));
  return database.update(drawerOf(w), (previous) => {
    const rewards = new Map(previous.rewards.map((r) => [r.date, r]));
    for (const [date, amount, before] of gains) rewards.set(date, { account: "", epoch: date, date, amount, balance: before + amount });
    return { ...previous, ...rest, accounts, rewards: [...rewards.values()].sort((a, b) => a.date - b.date), synced: true };
  });
}
