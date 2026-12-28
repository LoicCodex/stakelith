// Prepares what “My staking” shows, from what is stored in the browser. No network call here.
import * as database from "./database.js";
import * as bitcoin from "./bitcoin.js";
import { day, compoundApy, measuredApy, realApy, sum } from "./calculations.js";
import { TOKENS } from "./ethereum.js";
import { progress, wallets } from "./sync.js";

const CURRENCIES = { solana: "SOL", ton: "GRAM", ethereum: "ETH", bitcoin: "BTC", dollars: "USD", tron: "TRX", hyperliquid: "HYPE" };
// Over how many days to measure a token. In BTC, the rewards are so small that it takes a year to see them.
const MEASURE_DAYS = { ton: 30, ethereum: 30, bitcoin: 365, dollars: 30 };

export const shorten = (address) => `${address.slice(0, 4)}…${address.slice(-4)}`;

/** In the order chosen on the site. New ones come last. */
export async function orderedWallets() {
  const [list, order] = [await wallets(), await database.read("order", [])];
  const place = (w) => (order.includes(w.id) ? order.indexOf(w.id) : order.length);
  return list.sort((a, b) => place(a) - place(b));
}

/**
 * `names` gives the name and commission of each validator, `prices` this morning's prices until the current
 * ones arrive.
 */
export async function prepare({ names, prices }) {
  const [solana, advertised] = [await database.read("solana"), await database.read("advertised", {})];
  const list = await orderedWallets();
  const delegated = { tron: await database.read("tron", {}), hyperliquid: await database.read("hyperliquid", {}) };
  const rates = {};
  for (const token of new Set(list.flatMap((w) => Object.keys(w.balances)))) rates[token] = Object.values(await database.read(`rate ${token}`, {}));
  return {
    sync: await database.read("sync", { date: null, errors: [] }),
    ...progress(),
    prices: await database.read("prices", prices),
    solana,
    wallets: list.map((w) => {
      if (w.network === "solana") return solanaState(w, solana, names);
      return delegated[w.network] ? delegatedState(w, delegated[w.network]) : liquidState(w, rates, advertised);
    }),
  };
}

const summary = (w) => ({ id: w.id, network: w.network, name: w.name, currency: CURRENCIES[w.network], synced: w.synced, address: shorten(w.address) });

// --- Native staking on Solana ---------------------------------------------------

/** Groups the accounts: one line {epoch, date, amount, rate} per epoch, in order. */
function gainsPerEpoch(rewards) {
  const epochs = Map.groupBy(rewards.filter((r) => r.amount > 0), (r) => r.epoch);
  return [...epochs].sort((a, b) => a[0] - b[0]).map(([epoch, lines]) => {
    const amount = sum(lines.map((r) => r.amount));
    return { epoch, date: lines.findLast((r) => r.date)?.date ?? null, amount, rate: amount / sum(lines.map((r) => r.balance - r.amount)) };
  }).filter((g) => g.rate > 0 && Number.isFinite(g.rate));
}

/** Compound annual yield, from the average of the last epochs. */
function solanaApy(gains, network, count = 10) {
  const rates = gains.slice(-count).map((g) => g.rate);
  return rates.length && network ? compoundApy(sum(rates) / rates.length, network.epochs_per_year) : null;
}

function solanaState(w, network, names) {
  const accounts = [...w.accounts].sort((a, b) => b.stake - a.stake).map((a) => {
    const [name, commission] = names[shorten(a.validator)] ?? [];
    return {
      address: shorten(a.address),
      stake: a.stake,
      validator: name ?? shorten(a.validator),
      commission,
      // A withdrawn stake still earns until the end of the epoch of the withdrawal
      ended: Boolean(network) && a.endEpoch < network.epoch,
      apy: solanaApy(gainsPerEpoch(w.rewards.filter((r) => r.account === a.address)), network),
    };
  });
  const gains = gainsPerEpoch(w.rewards);
  const apy = solanaApy(gains, network);
  return {
    ...summary(w),
    value: sum(accounts.filter((a) => !a.ended).map((a) => a.stake)),
    accounts,
    apy,
    real_apy: apy == null ? null : realApy(apy, network.inflation),
    gains,
  };
}

// --- TRON and Hyperliquid: the stake is entrusted to a validator, who pays the rewards -----

function delegatedState(w, known) {
  const accounts = [...w.accounts].sort((a, b) => b.stake - a.stake).map(({ validator, stake }) => {
    const { name, commission = null, apy = validator ? null : 0 } = known[validator] ?? {};
    return { address: null, stake, validator: name ?? (validator ? shorten(validator) : null), commission, ended: false, apy };
  });
  const value = sum(accounts.map((a) => a.stake));
  const gains = w.rewards.filter((r) => r.balance > r.amount)
    .map(({ date, amount, balance }) => ({ date, amount, rate: amount / (balance - amount) }));
  let days = null, apy = null;
  if (w.network === "hyperliquid") { // one reward per day, restaked by itself
    const recent = gains.slice(-30).map((g) => g.rate);
    days = 30;
    if (recent.length) apy = compoundApy(sum(recent) / recent.length, 365.25);
  } else if (value) { // the rewards wait to be claimed: the yield comes from the rules of the network
    apy = sum(accounts.map((a) => a.stake * (a.apy ?? 0))) / value;
  }
  return { ...summary(w), value, accounts, apy, days, gains, claimable: w.claimable ?? null };
}

// --- Tokens: the number of tokens does not move, their value goes up ----------

function liquidState(w, rates, advertised) {
  const positions = [], gains = new Map(), days = MEASURE_DAYS[w.network];
  for (const [token, byDay] of Object.entries(w.balances)) {
    const balances = Object.entries(byDay).sort(([a], [b]) => (a < b ? -1 : 1));
    const balance = balances.at(-1)[1];
    if (token === bitcoin.TOKEN && balance) {
      // Babylon pays in another token: the locked BTC don't grow
      positions.push({ token, balance, rate: null, value: balance, apy: null, advertised: null });
      continue;
    }
    const points = [...rates[token]].sort((a, b) => a[0] - b[0]);
    if (!points.length || !balances.some(([, b]) => b)) continue;
    const [latest, rate] = points.at(-1);
    // stETH and eETH are shown in ETH: their number grows, not their value
    const inShares = Boolean(TOKENS[token]?.shares);
    positions.push({
      token, balance: inShares ? balance * rate : balance, rate: inShares ? null : rate, value: balance * rate,
      apy: measuredApy(points.filter(([date]) => date >= latest - days * 86400)),
      advertised: advertised[token] ?? null,
    });
    for (const [date, amount, value] of liquidGains(balances, points)) {
      const before = gains.get(day(date)) ?? [date, 0, 0];
      gains.set(day(date), [Math.max(date, before[0]), before[1] + amount, before[2] + value]);
    }
  }
  const value = sum(positions.map((x) => x.value));
  const measured = positions.filter((x) => x.apy !== null && x.value);
  return {
    ...summary(w),
    value,
    positions: positions.filter((x) => x.value).sort((a, b) => b.value - a.value),
    days,
    deposit: w.deposit,
    total_gain: w.deposit && w.synced ? value - w.deposit : null,
    // A token without a measured yield counts as zero, otherwise the counter would go too fast
    apy: measured.length ? sum(measured.map((x) => x.apy * x.value)) / value : null,
    gains: [...gains.values()].sort((a, b) => a[0] - b[0]).filter(([, , before]) => before)
      .map(([date, amount, before]) => ({ date, amount, rate: amount / before })),
  };
}

/** One [date, gain, value before the gain] per reading of the rate. */
function liquidGains(balances, points) {
  // Last known balance on that day. Before the first sync, we take the first one
  const balanceOn = (wanted) => (balances.findLast(([d]) => d <= wanted) ?? balances[0])[1];
  return points.slice(1).map(([date, rate], i) => {
    const [dayBefore, before] = points[i];
    const balance = balanceOn(day(dayBefore));
    return [date, balance * (rate - before), balance * before];
  });
}
