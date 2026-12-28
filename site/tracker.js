// The dashboard: what your wallets earn.
import { connectStartForm, saveWallet, isSecret, networkOf } from "./address.js";
import { createCore, label } from "./core-sample.js";
import { ask, fetchJson, fetchPlatforms, reference, store, stored } from "./data.js";
import { createScatter, createChart } from "./charts.js";
import { LOCALE, t, tElements, tMessage } from "./language.js";
import { createMenu } from "./menu.js";
import { axisMoney, convert, money, ready, shortMoney } from "./money.js";
import { makeSortable } from "./reorder.js";
import { createSettings } from "./sliders.js";
import { progress, createSummary, nameOf } from "./summary.js";
import { simulate, estimatedValue } from "./simulation.js";
import {
  YEAR, EASE, DAY, NAMES, UNITS, calm, choiceGroup, countTo, createCounter, fit, shortDate, longDate, duration, write, el, integer,
  axisLabel, parseNumber, monthsAndYears, currency, percent, simplePercent, reorderRows, table,
} from "./tools.js";
import { CRITERIA, search, criteriaOf, validatorRow, rankBy, reasonsOf } from "./validators.js";

const $ = (id) => document.getElementById(id);
const now = () => Date.now() / 1000;

let demo = new URLSearchParams(location.search).has("demo");
let state = null;
let prices = {}; // in the chosen currency
let validators = { epoch: null, list: [] };

$("stacking").append(...["ton", "solana", "ethereum", "ton", "bitcoin", "solana"].map((crypto, n) => el("i", { "data-crypto": crypto, "--n": n })));

// --- Data -------------------------------------------------------------------------------

async function load() {
  if (!demo) {
    try {
      const [e, v] = await Promise.all([ask("state"), ask("validators"), ready]);
      return { state: e, validators: v };
    } catch (error) {
      if (error.status !== 404) throw error;
      demo = true; // the pages are open without the Python program: we show the demo
    }
  }
  const [e, v] = await Promise.all([fetchJson("demo.json"), fetchJson("validators.json"), ready]);
  rejuvenate(e);
  entrust(e.wallets, v.list);
  return { state: e, validators: v };
}

/** Shifts the dates of the demo so that its last sync is recent, and translates the names it made up. */
function rejuvenate({ sync, solana, wallets }) {
  const shift = now() - 600 - sync.date;
  sync.date += shift;
  solana.start += shift;
  solana.end += shift;
  for (const w of wallets) {
    w.name = tMessage(w.name);
    for (const a of w.accounts ?? []) a.validator = tMessage(a.validator);
    for (const g of w.gains) g.date += shift;
  }
}

/** The wallets of the demo are made up, not the validators: their SOL go to the real one with the closest yield. */
function entrust(wallets, list) {
  const accounts = wallets.filter((w) => w.network === "solana").flatMap((w) => w.accounts);
  const gap = (v) => Math.abs(v.apy - accounts[0].apy);
  const [selected] = list.filter((v) => v.risk === "low" && v.name !== v.id).sort((a, b) => gap(a) - gap(b));
  if (!selected) return;
  selected.mine = true;
  for (const a of accounts) Object.assign(a, { validator: selected.name, commission: selected.commission });
}

let timer, round = 0;
async function refresh() {
  clearTimeout(timer);
  const thisRound = ++round;
  let delay = 10_000;
  try {
    const data = await load();
    // A more recent request left in the meantime: this answer would show a wallet that is already removed
    if (thisRound !== round) return;
    [state, validators] = [data.state, data.validators];
    render();
    if (!state.running) heartbeat();
    else delay = 800; // during a sync, each figure shows up as soon as it is read
  } catch (error) {
    if (thisRound !== round) return;
    console.error(error);
    square.className = "warning";
    report(["status" in error ? error.message : t`The site ran into an error. Reload the page.`]);
    delay = 3000; // the page updates by itself as soon as the program answers
  }
  if (!demo) timer = setTimeout(refresh, delay);
}

function report(messages) {
  const banner = $("errors");
  banner.hidden = !messages.length;
  // Without a change, we touch nothing: a screen reader would repeat the message
  if (banner.dataset.text === messages.join()) return;
  banner.dataset.text = messages.join();
  banner.replaceChildren(...messages.map((m) => el("p", {}, m)));
}

// --- Display ------------------------------------------------------------------------------

function render() {
  const empty = !state.wallets.length;
  const waiting = !empty && state.running && !state.wallets.some((w) => w.synced);
  $("empty").hidden = !empty;
  $("waiting").hidden = !waiting;
  $("dashboard").hidden = empty || waiting;
  $("demo-banner").hidden = !demo;
  $("open-add").hidden = demo || empty;
  $("sync").hidden = empty;
  $("hide-amounts").hidden = empty || waiting;
  renderStatus();

  if (empty) showEmpty();
  if (empty || waiting) return;

  // During a sync, this function runs every second: we only redraw what has changed
  const { wallets, solana } = state;
  prices = convert(state.prices);
  tick();
  if (hasChanged("pace", [prices, wallets.map((w) => [w.value, w.apy])])) renderPace();
  if (hasChanged("core", [solana?.epoch, state.running, prices, wallets.map((w) => [w.id, w.name, w.value, w.gains.length])])) renderCore();
  if (hasChanged("gains", [prices, wallets.map((w) => w.gains)])) renderGains();
  if (!dragging()) renderWallets();
  if (hasChanged("validators", validators)) renderValidators();
  if (!settingsTouched && hasChanged("simulation", wallets.map((w) => [w.network, w.value, w.apy].join()).sort())) prepareSimulation();
}

const fingerprints = new Map();
/** True if this data is different from the last time. */
function hasChanged(name, data) {
  const fingerprint = JSON.stringify(data);
  if (fingerprints.get(name) === fingerprint) return false;
  fingerprints.set(name, fingerprint);
  return true;
}

// Another currency: everything is written again, even if one is worth exactly the same as the other
addEventListener("currency", () => {
  fingerprints.clear();
  shownValue = null; // it is the same value: the counter has nowhere to roll to
  if (state) render();
});

let emptyCore = null;
/** As long as no address is tracked: a core of what the site can read. */
function showEmpty() {
  if (emptyCore) return;
  emptyCore = createCore($("empty-core"));
  emptyCore.show([
    ["dollars", "USD", t`Aave, Sky, Ethena…`], ["hyperliquid", "HYPE", t`every day`], ["tron", "TRX", t`every claim`],
    ["bitcoin", "BTC", "Babylon, LBTC, eBTC"], ["ethereum", "ETH", t`stETH, rETH and nine others`],
    ["ton", "GRAM", "tsTON, stGRAM, hGRAM"], ["solana", "SOL", t`every reward`],
  ].map(([crypto, unit, text]) => ({ key: crypto, crypto, thickness: 1, label: label(unit, text) })));
}

// The small square: green when all is well, yellow during a sync, red if something was missing
const square = $("refresh");

function renderStatus() {
  const { date, errors } = state.sync;
  const justFinished = square.disabled && !state.running;
  write($("status"), state.running
    ? `${state.step ? tMessage(state.step) : t`Updating`}…`
    : !date ? "" : now() - date < 60 ? t`Updated just now` : t`Updated ${duration(now() - date)} ago`);
  square.disabled = state.running;
  square.className = state.running ? "running" : errors.length ? "warning" : "";
  if (justFinished && !calm) {
    square.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(4)" }], { duration: 800, easing: EASE, pseudoElement: "::before" });
  }
  report(state.running ? [] : errors.map(tMessage));
}

/** A discreet beat each time the program has answered. */
function heartbeat() {
  if (!calm && !document.hidden) square.animate([{ transform: "scale(1.45)" }, { transform: "none" }], { duration: 420, easing: EASE });
}

const priceOf = (w) => prices[w.currency] ?? 0;
/**
 * During the very first sync, the price sometimes comes after the rewards: we don't show “0” while waiting for it.
 */
const pricesKnown = () => state.wallets.every((w) => !w.value || priceOf(w));
const inTotal = (f) => state.wallets.reduce((sum, w) => sum + f(w) * priceOf(w), 0);

const count = createCounter($("counter"), 4); // a cent takes hours to fall: we also show the next decimals
let counterVisible = true;
new IntersectionObserver(([e]) => { counterVisible = e.isIntersecting; }).observe($("counter"));

let shownValue = null;
function tick() {
  if (!state?.wallets.length || !counterVisible || document.hidden) return;
  if (!pricesKnown()) return count(null);
  const moment = now();
  const elapsed = moment - (state.sync.date ?? moment);
  const value = inTotal((w) => estimatedValue(w.value, w.apy, elapsed));
  // When a sync changes the value, the counter rolls to it instead of jumping
  shownValue = shownValue === null || calm || Math.abs(value - shownValue) < 1e-4 ? value : shownValue + (value - shownValue) * .4;
  count(shownValue);
}

const pace = [[t`Per day`, DAY / YEAR], [t`Per month`, 1 / 12], [t`Per year`, 1]].map(([name, share]) => {
  const value = el("dd", { class: "amount" });
  $("pace").append(el("div", {}, el("dt", {}, name), value));
  return { share, value };
});

function renderPace() {
  const perYear = inTotal((w) => w.value * (w.apy ?? 0));
  const text = (n) => (pricesKnown() ? `≈ ${shortMoney(n)}` : "…");
  // All three must fit on a phone: we measure the final amounts, then they roll from the previous ones
  for (const { share, value } of pace) write(value, text(perYear * share));
  fit($("pace"));
  if (pricesKnown()) for (const { share, value } of pace) countTo(value, perYear * share, text);
}
addEventListener("resize", () => { fit($("pace")); fit($("total-gains")); });

// --- The core: everything you are staking, then the rewards of each crypto ---------------------------

const summary = createSummary({ container: $("core"), tabs: $("core-tabs"), legend: $("core-caption") }, (view) => {
  $("epoch").hidden = view !== "solana" || !state.solana;
  renderEpoch();
});

function renderCore() {
  summary.show(state.wallets, priceOf);
  if ($("core").hidden) write($("core-caption"), state.running ? t`Your first layers are on their way…` : t`Nothing to stack yet.`);
}

function renderEpoch() {
  if ($("epoch").hidden) return;
  const { share, text } = progress(state.solana, now());
  $("epoch").style.setProperty("--share", share);
  write($("core-caption"), t`Epoch ${state.solana.epoch}: ${text}`);
}

// --- Cumulative rewards ---------------------------------------------------------------------------

let days = 30;
const PERIODS = [[7, t`7 days`], [30, t`30 days`], [90, t`90 days`], [365, t`1 year`]];
const gainsChart = createChart($("gains-chart"), {
  title: () => t`Cumulative rewards over ${days} days`, formatX: shortDate, formatY: money, formatAxis: axisMoney,
  stepsX: [DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 61 * DAY, 91 * DAY], maskable: true, stacked: true,
});
choiceGroup($("periods"), PERIODS, days, (value) => { days = value; renderGains(); });

const midnight = (date) => new Date(date * 1000).setHours(0, 0, 0, 0) / 1000;

function renderGains() {
  const start = now() - days * DAY;
  const series = Object.keys(NAMES).map((network) => {
    const byDay = new Map();
    for (const w of state.wallets.filter((q) => q.network === network)) {
      for (const g of w.gains) {
        if (g.date >= start) byDay.set(midnight(g.date), (byDay.get(midnight(g.date)) ?? 0) + g.amount * priceOf(w));
      }
    }
    const sorted = [...byDay].sort((a, b) => a[0] - b[0]);
    let soFar = 0;
    const points = sorted.map(([day, gain]) => [day, soFar += gain]);
    if (points.length) points.unshift([points[0][0] - DAY, 0]);
    return { name: NAMES[network], crypto: network, points };
  });
  const partial = series.filter((s) => s.points.length && s.points[0][0] > start + 3 * DAY);
  $("history").textContent = partial
    .map((s) => t`The ${s.name} history starts on ${longDate(s.points[0][0])}.`).join(" ");
  $("total-gains").hidden = !pricesKnown();
  gainsChart.show(pricesKnown() ? series : []);
  const total = series.reduce((sum, s) => sum + (s.points.at(-1)?.[1] ?? 0), 0);
  const text = (n) => `+${money(n)}`;
  write($("total-gains"), text(total));
  fit($("total-gains"));
  countTo($("total-gains"), total, text);
}

/** A table for Excel: one line per reward, in the currency received. */
function downloadCsv() {
  const comma = (1.5).toLocaleString(LOCALE).includes(",");
  const number = (n) => (comma ? String(n).replace(".", ",") : String(n));
  // Excel runs whatever starts with = + - or @: an apostrophe prevents it
  const text = (x) => `"${String(x).replace(/^[=+\-@]/, "'$&").replaceAll('"', '""')}"`;
  const lines = state.wallets.flatMap((w) => w.gains.map((g) => [g.date, w, g])).sort((a, b) => a[0] - b[0])
    .map(([date, w, g]) => [new Date(date * 1000).toLocaleDateString("sv"), text(nameOf(w)), text(w.address), number(g.amount), w.currency]);
  const titles = [t`Date`, t`Wallet`, t`Address`, t`Earned`, t`Crypto`].map(text);
  const content = [titles, ...lines].map((line) => line.join(comma ? ";" : ",")).join("\r\n");
  const link = el("a", { href: URL.createObjectURL(new Blob(["\ufeff", content], { type: "text/csv" })), download: "stakelith.csv" });
  link.click();
  URL.revokeObjectURL(link.href);
}
$("download").addEventListener("click", downloadCsv);

// --- Wallets -----------------------------------------------------------------------------------------

const lastShown = new Map(); // last values shown, to make the figures roll

function stat(w, name, value, format, precision, maskable) {
  const number = el("dd", { class: maskable ? "amount" : null });
  if (typeof value === "number") {
    const key = `${w.id} ${name}`;
    number.value = lastShown.get(key);
    lastShown.set(key, value);
    countTo(number, value, format);
  } else number.textContent = t`Not known yet`;
  return el("div", {}, el("dt", {}, name), number,
    precision ? el("dd", { class: `note${maskable ? " amount" : ""}` }, precision) : null);
}

function statsFor(w) {
  const inCurrency = (n) => currency(n, w.currency);
  const stats = [stat(w, t`Value`, w.value, inCurrency, priceOf(w) ? money(w.value * priceOf(w)) : t`waiting for the price`, true)];
  const last = w.gains.at(-1);
  if (w.total_gain != null) {
    stats.push(stat(w, t`Gain since the start`, w.total_gain, (n) => `${n >= 0 ? "+" : ""}${inCurrency(n)}`,
      t`for ${inCurrency(w.deposit)} deposited`, true));
  }
  if (w.network === "solana") {
    if (last) stats.push(stat(w, t`Latest reward`, last.amount, (n) => `+${inCurrency(n)}`, t`epoch ${last.epoch}`, true));
    stats.push(
      stat(w, t`Annual yield`, w.apy, percent, t`over 10 epochs`),
      stat(w, t`Real yield`, w.real_apy, percent, t`after inflation`));
  } else if (w.apy != null) {
    stats.push(stat(w, t`Annual yield`, w.apy, percent, w.days ? t`over ${w.days} days` : t`at today’s rate`));
  }
  if (w.claimable) stats.push(stat(w, t`To claim`, w.claimable, (n) => `+${inCurrency(n)}`, priceOf(w) ? money(w.claimable * priceOf(w)) : "", true));
  return stats;
}

function messageFor(w) {
  if (!w.synced) return state.running ? t`First reading in progress…` : t`Not read yet. Click the small square at the top to try again.`;
  if (w.value) return null;
  return {
    solana: t`No active stake found for this address, or it is already tracked in another wallet. Tokens such as JitoSOL aren’t supported yet.`,
    ton: t`No staking token found: no tsTON, stGRAM or hGRAM.`,
    ethereum: t`No staking token found at this address. Solo validators with 32 ETH aren’t supported yet.`,
    bitcoin: t`No staked BTC found at this address, neither with Babylon nor in LBTC or eBTC.`,
    tron: t`No staked TRX at this address. The sTRX token is not supported yet.`,
    hyperliquid: t`No HYPE entrusted to a validator from this address.`,
    dollars: t`No lent dollars found. A USDT or USDC sitting in your wallet earns nothing.`,
  }[w.network];
}

function detailTable(w) {
  if (w.accounts?.length) {
    return table([
      ...(w.network === "solana" ? [{ title: t`Stake account`, maskable: true, value: (a) => a.address }] : []),
      { title: t`Validator`, value: (a) => (a.ended ? t`${a.validator} (withdrawn)` : a.validator ?? t`No vote`) },
      { title: t`Commission`, number: true, value: (a) => (a.validator ? simplePercent(a.commission) : "") },
      { title: t`Stake`, number: true, maskable: true, value: (a) => currency(a.stake, w.currency) },
      { title: t`Yield`, number: true, value: (a) => percent(a.apy) },
    ], w.accounts);
  }
  if (!w.positions?.length) return null;
  return table([
    { title: t`Token`, value: (x) => x.token },
    { title: t`Quantity`, number: true, maskable: true, value: (x) => currency(x.balance, "") },
    { title: t`Value of one token`, number: true, value: (x) => (x.rate ? `${x.rate.toLocaleString(LOCALE, { maximumFractionDigits: 4 })} ${w.currency}` : `1 ${w.currency}`) },
    { title: t`Measured`, number: true, value: (x) => (x.apy == null ? t`paid in BABY` : percent(x.apy)) },
    ...(w.positions.some((x) => x.advertised) ? [{ title: t`Advertised`, number: true, value: (x) => (x.advertised ? percent(x.advertised) : "") }] : []),
  ], w.positions);
}

let toastTimer;
/**
 * Confirms the removal. After a mistake, one click brings the wallet back: its rewards are read again on
 * the blockchain.
 */
function confirmRemoval(wallet) {
  const closeButton = el("button", { class: "button" }, t`Close`);
  const trackAgain = el("button", { class: "link" }, t`Track it again`);
  const hide = () => { $("removal").hidden = true; };
  closeButton.addEventListener("click", hide);
  trackAgain.addEventListener("click", async () => {
    hide();
    await saveWallet(wallet).catch(() => {});
    refresh();
  });
  $("removal").replaceChildren(el("span", {}, t`Wallet “${wallet.name}” removed.`), trackAgain, closeButton);
  $("removal").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, 10_000);
}

const cards = new Map(); // id -> card
const list = $("wallets");

const dragging = makeSortable(list, async (moved) => {
  const order = [...list.children].map((card) => card.walletId);
  state.wallets.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const place = order.indexOf(moved.walletId);
  $("announcement").textContent = t`${state.wallets[place].name}: position ${place + 1} of ${order.length}.`;
  if (demo) return render();
  clearTimeout(timer);
  round += 1; // an answer sent before the drag would show the old order
  await ask("wallets", "PUT", order).catch(() => {});
  refresh();
});

function renderWallets() {
  const { wallets, running } = state;
  const present = new Set(wallets.map((w) => w.id));
  for (const id of cards.keys()) if (!present.has(id)) { cards.get(id).remove(); cards.delete(id); }
  for (const w of wallets) {
    if (cards.get(w.id)?.querySelector("[data-ready]")) continue; // it is waiting for the second click: we leave it alone
    if (!hasChanged(`card ${w.id}`, [w, prices[w.currency], !w.synced && running]) && cards.has(w.id)) continue;
    const fresh = Object.assign(createCard(w), { walletId: w.id });
    cards.get(w.id)?.replaceWith(fresh);
    cards.set(w.id, fresh);
  }
  wallets.forEach((w, place) => {
    const card = cards.get(w.id);
    if (list.children[place] !== card) list.insertBefore(card, list.children[place] ?? null);
    card.querySelector(".handle").disabled = wallets.length < 2;
  });
}

const expanded = new Set(); // the cards whose details are open

function createCard(w) {
  const message = messageFor(w);
  const table = detailTable(w);
  const details = table && el("details", { open: expanded.has(w.id) ? "" : null },
    el("summary", {}, t`Details`), el("div", { class: "scrollable" }, table));
  details?.addEventListener("toggle", () => { if (details.open) expanded.add(w.id); else expanded.delete(w.id); });
  return el("article", { class: "wallet", "data-crypto": w.network },
    el("div", { class: "band" },
      el("button", { class: "handle", type: "button", title: t`Drag to reorder`, "aria-label": t`Move ${w.name} with the arrow keys` }),
      demo ? null : removeButton(w)),
    el("div", { class: "heading" }, el("h3", {}, nameOf(w)), el("p", { class: "amount" }, `${NAMES[w.network]}, ${w.address}`)),
    message ? el("p", { class: "note" }, message) : null,
    w.synced && w.value ? el("dl", { class: "stats" }, ...statsFor(w)) : null,
    details);
}

/** The cross of a card. It takes two clicks, so as not to erase a history by mistake. */
function removeButton(w) {
  const button = el("button", { class: "remove", type: "button" });
  const arm = (on) => {
    button.toggleAttribute("data-ready", on);
    button.textContent = on ? t`Erase its history too?` : "×";
    button.title = on ? "" : t`Stop tracking`;
    button.ariaLabel = on ? null : t`Stop tracking`;
  };
  arm(false);
  button.addEventListener("click", async () => {
    if (!button.hasAttribute("data-ready")) {
      arm(true);
      setTimeout(() => arm(false), 4000);
      return;
    }
    const removed = await ask(`wallets/${w.id}`, "DELETE").catch(() => null);
    if (removed) confirmRemoval(removed);
    refresh(); // also shows the error, if the program no longer answers
  });
  return button;
}

// --- Validators ----------------------------------------------------------------------------------------------

let criterion = "apy";
let visibleCount = 8;
const scatter = createScatter($("validators-chart"), {
  title: t`Irregularity and yield of each validator`, formatX: simplePercent, formatY: simplePercent,
  labelX: t`More irregular rewards →`, labelY: t`↑ Earns more`,
});

function renderValidators() {
  const mine = validators.list.filter((v) => v.mine);
  $("validators-block").hidden = !mine.length;
  if (!mine.length) return;
  const available = criteriaOf(validators.list);
  if (!available.some(([key]) => key === criterion)) criterion = "apy";
  choiceGroup($("criteria"), available, criterion, (key) => {
    criterion = key;
    rankAgain();
  });
  rankAgain();
}

function rankAgain() {
  const { title, format, note } = CRITERIA[criterion];
  const sorted = rankBy(validators.list, criterion);
  const mine = sorted.find((v) => v.mine);
  const middle = sorted[Math.floor(sorted.length / 2)];
  const name = el("strong", {}, mine.name);
  $("validators-summary").replaceChildren(...(mine.rank === 1
    ? tElements`${name} ranks first out of ${sorted.length}: ${format(mine[criterion])}, against ${format(middle[criterion])} for the validator in the middle.`
    : tElements`${name} ranks number ${mine.rank} out of ${sorted.length}: ${format(mine[criterion])}, against ${format(middle[criterion])} for the validator in the middle.`));
  $("validator-titles").replaceChildren(...[t`Rank`, t`Validator`, title, t`Commission`, t`Risk`].map((text, i) =>
    el("span", { class: ["rank", null, null, "number wide-only", "wide-only"][i] }, text)));

  const matches = search(sorted, $("search").value);
  const found = matches ?? sorted;
  const shown = found.filter((v, i) => i < visibleCount || (v.mine && !matches));
  $("more-validators").hidden = visibleCount >= found.length;
  $("criterion-note").textContent = found.length ? note : t`No validator by that name in the ranking.`;
  reorderRows($("validator-list"), shown.map((v) => validatorRow(v, criterion, sorted[0][criterion])));

  const best = new Set(sorted.slice(0, 8));
  scatter.show(validators.list.map((v) => ({
    key: v.id, name: v.name, x: v.irregularity, y: v.apy, size: v.stake, mine: v.mine, highlighted: best.has(v),
    color: { low: "var(--low)", medium: "var(--medium)", high: "var(--high)" }[v.risk],
    lines: [
      { value: percent(v.apy), name: t`per year`, public: true },
      { value: `${integer(v.stake)} SOL`, name: t`delegated`, public: true },
      { value: t`Risk: ${tMessage(v.risk)}`, name: reasonsOf(v), public: true },
    ],
  })));
}

$("search").addEventListener("input", rankAgain);
$("more-validators").addEventListener("click", () => { visibleCount += 20; rankAgain(); });

// --- Simulation -------------------------------------------------------------------------------------------------

let selected = null;
let settingsTouched = false;
let capital = 0; // the amount shown, to keep the same value from one crypto to another
let platforms = null; // loaded when looking at a crypto you don't own
let others = []; // the cryptos you don't own
const simulationChart = createChart($("simulation-chart"), {
  title: () => t`Simulated rewards, restaked or withdrawn`, formatX: monthsAndYears, stepsX: [3, 6, 12, 24, 60], maskable: true,
  formatY: (n) => currency(n, UNITS[selected]), formatAxis: (n) => axisLabel(n, UNITS[selected]),
});

function prepareSimulation() {
  const mine = new Map(); // the biggest wallet of each network
  for (const w of state.wallets) if (w.value > (mine.get(w.network)?.value ?? 0)) mine.set(w.network, w);
  if (!mine.has(selected)) selected = [...mine.keys()][0] ?? "solana";
  offerCryptos(mine);
  $("simulation-source").textContent = "";
  const w = mine.get(selected);
  simulateWith(w?.value || 100, w?.apy ?? .05, w?.accounts?.[0]?.commission ?? 0);
}

/** The tabs of your cryptos, and a menu to look at the others. */
function offerCryptos(mine) {
  choiceGroup($("currencies"), [...mine.keys()].map((n) => [n, UNITS[n]]), selected, (network) => {
    selected = network;
    settingsTouched = false;
    prepareSimulation();
  });
  others = Object.keys(NAMES).filter((n) => !mine.has(n));
  $("other-crypto").hidden = !others.length;
  nameOther();
}

/** The button of the menu takes the name of the crypto we are looking at. */
function nameOther() {
  const looking = others.includes(selected);
  $("other-crypto").textContent = looking ? NAMES[selected] : t`Other crypto`;
  $("other-crypto").setAttribute("aria-pressed", looking);
}

createMenu($("other-crypto"), {
  read: () => [others.map((n) => ({ value: n, code: UNITS[n], name: n === "dollars" ? "USDT, USDC" : NAMES[n] }))],
  current: () => selected,
  choose: lookAt,
});

/** A crypto you don't own: the same amount of money, at the rate of its biggest platform. */
async function lookAt(network) {
  platforms ??= await fetchPlatforms().catch(() => null);
  const platform = platforms && reference(platforms, network);
  if (!platform) {
    prepareSimulation();
    $("simulation-source").textContent = t`No known yield for ${NAMES[network]} right now.`;
    return;
  }
  const currentPrice = (n) => state.prices[UNITS[n]] ?? platforms.prices[UNITS[n]];
  const principal = capital * currentPrice(selected) / currentPrice(network);
  selected = network;
  settingsTouched = true; // the next sync must not bring you back to your own cryptos
  for (const b of $("currencies").children) b.setAttribute("aria-pressed", false);
  nameOther();
  $("simulation-source").textContent = [
    t`Same amount of money, at the ${platform.name} rate.`,
    network === "dollars" ? t`A lending rate changes all the time.` : platform.measured ? "" : t`It is advertised, not measured.`,
  ].filter(Boolean).join(" ");
  simulateWith(Number.isFinite(principal) && principal ? principal : 100, platform.apy, 0);
}

function simulateWith(principal, apy, commission) {
  createSettings($("settings"), { capital: principal, apy, monthlyDeposit: 0, years: 5 }, UNITS[selected], (values, touched) => {
    settingsTouched ||= touched;
    ({ capital } = values);
    showSimulation(values, commission);
  });
}

function showSimulation(values, commission) {
  const unit = UNITS[selected];
  const compute = (grossApy) => simulate({ ...values, grossApy, commission: 0 });
  const r = compute(values.apy);
  const strong = (n) => el("strong", { class: "amount" }, currency(n, unit));
  countTo($("result-gains"), r.gains, (n) => `+${currency(n, unit)}`);
  $("result-text").replaceChildren(
    ...tElements`${strong(r.final)} in total, including ${strong(r.gains - r.withdrawnGains)} from compound interest.`,
    ...(commission && commission < 1
      ? [" ", ...tElements`Commission paid: ${strong(compute(values.apy / (1 - commission)).final - r.final)}.`]
      : []));
  simulationChart.show([
    { name: t`Rewards restaked`, crypto: selected, points: r.restaked },
    { name: t`Rewards withdrawn`, crypto: selected, points: r.withdrawn, guide: true },
  ]);
}

// --- Controls -------------------------------------------------------------------------------------------------------

function hideAmounts(on) {
  document.body.classList.toggle("masked", on);
  $("hide-amounts").title = $("hide-amounts").ariaLabel = on ? t`Show amounts` : t`Hide amounts`;
  store("stakelith:hidden", on ? "1" : "");
}
$("hide-amounts").addEventListener("click", () => hideAmounts(!document.body.classList.contains("masked")));
hideAmounts(Boolean(stored("stakelith:hidden")));

square.addEventListener("click", async () => {
  state.running = true; // the square reacts right away, even before the program answers
  state.step = null;
  renderStatus();
  if (demo) return setTimeout(replayDemo, 1200);
  await ask("sync", "POST").catch(() => {});
  setTimeout(refresh, 200);
});

/** In the demo, a pretend sync: it brings the counter back in line, like a real one. */
function replayDemo() {
  const moment = now();
  for (const w of state.wallets) w.value = estimatedValue(w.value, w.apy, moment - state.sync.date);
  state.sync.date = moment;
  state.running = false;
  render();
}

const form = $("add-form");
const HINTS = {
  auto: t`The network is detected from the address. For a 0x address, we look everywhere: ETH, BTC, dollars and HYPE.`,
  solana: t`SOL staked with a validator, for example from a Ledger or Phantom.`,
  ton: t`The tsTON (Tonstakers), stGRAM (bemo) and hGRAM (Hipo) tokens.`,
  ethereum: t`The stETH, rETH, cbETH, weETH tokens and seven others.`,
  bitcoin: t`A bc1 address that stakes with Babylon, or a 0x address that holds LBTC or eBTC.`,
  tron: t`Locked TRX, the ones you voted with, and rewards waiting to be claimed.`,
  hyperliquid: t`HYPE entrusted to a validator.`,
  dollars: t`USDT, USDC and USDS lent on Ethereum, through Aave, Sky, Ethena, Maple, Compound, Fluid or Steakhouse.`,
};

const WITH_DEPOSIT = ["ton", "ethereum", "bitcoin", "dollars"]; // elsewhere, each reward is read one by one

function selectNetwork(network) {
  form.elements.network.value = network;
  $("network-hint").textContent = HINTS[network];
  $("deposit-field").hidden = !WITH_DEPOSIT.includes(network);
  if (WITH_DEPOSIT.includes(network)) $("deposit-name").textContent = t`${UNITS[network]} deposited in total (optional)`;
}

const openDialog = () => { $("add-error").textContent = ""; selectNetwork(form.elements.network.value); $("add-dialog").showModal(); };
$("open-add").addEventListener("click", openDialog);
$("open-add-empty").addEventListener("click", openDialog);
$("close-add").addEventListener("click", () => $("add-dialog").close());
connectStartForm($("start-form"), () => setTimeout(refresh, 150));
form.elements.address.addEventListener("input", (e) => {
  const found = networkOf(e.target.value.trim());
  // If a 0x network is already chosen, we leave it alone
  if (found && !(found === "auto" && ["ethereum", "bitcoin", "dollars", "hyperliquid"].includes(form.elements.network.value))) selectNetwork(found);
});
form.addEventListener("change", (e) => { if (e.target.name === "network") selectNetwork(e.target.value); });
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const { network, address, name, deposit } = Object.fromEntries(new FormData(form));
  if (!networkOf(address.trim()) && isSecret(address)) {
    form.elements.address.value = "";
    $("add-error").textContent = t`This looks like a recovery phrase or a private key, so we erased it. Never paste it on a website.`;
    return;
  }
  const account = WITH_DEPOSIT.includes(network) && deposit.trim();
  const amount = parseNumber(deposit);
  if (account && !(amount >= 0)) {
    $("add-error").textContent = t`The deposit must be a number, for example 120.5.`;
    return;
  }
  try {
    const choices = network === "auto" ? networkOf(address.trim()) ?? "auto" : network;
    await saveWallet({ network: choices, address, name, deposit: account ? amount : null });
    form.reset();
    $("add-dialog").close();
    setTimeout(refresh, 150);
  } catch (error) {
    $("add-error").textContent = error.message;
  }
});

refresh();
setInterval(tick, calm ? 1000 : 200);
setInterval(() => {
  if (!state?.wallets.length || document.hidden) return;
  if (!state.running) renderStatus();
  renderEpoch();
}, 30_000);
