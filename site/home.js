// The home page: figures measured today, and a few things to try right away.
import { connectStartForm } from "./address.js";
import { createCore, label } from "./core-sample.js";
import { fetchJson, fetchPlatforms, fetchValidators, reference } from "./data.js";
import { createChart } from "./charts.js";
import { t, tMessage } from "./language.js";
import { convert, money, ready } from "./money.js";
import { createSettings } from "./sliders.js";
import { createSummary } from "./summary.js";
import { simulate, estimatedValue } from "./simulation.js";
import {
  NAMES, UNITS, calm, choiceGroup, countTo, createCounter, fullDate, duration, write, monthsAndYears,
  axisLabel, currency, percent, reorderRows,
} from "./tools.js";
import { search, criteriaOf, validatorRow, rankBy } from "./validators.js";

const $ = (id) => document.getElementById(id);
const now = () => Date.now() / 1000;
let data = null;

connectStartForm($("start-form"), () => { location.href = "tracker.html"; });

/** Repeats an action while the element is on screen: nothing works behind the visitor's back. */
function whileVisible(element, action, delay) {
  let timer = 0;
  new IntersectionObserver(([e]) => {
    clearInterval(timer);
    if (!e.isIntersecting) return;
    action();
    timer = setInterval(action, delay);
  }).observe(element);
}

// --- The core of the cryptos -----------------------------------------------------------

function showCore() {
  const core = createCore($("core"), {
    onChoice: (crypto) => { location.href = `platforms.html#${crypto}`; },
  });
  const measured = Object.keys(NAMES).map((crypto) => [crypto, reference(data, crypto)]).filter(([, p]) => p);
  core.show(measured.reverse().map(([crypto, p]) => ({
    key: crypto, crypto, thickness: p.apy,
    label: label(percent(p.apy), t`${UNITS[crypto]}, with ${p.name}`, `platforms.html#${crypto}`),
  })));
  $("core-caption").textContent = t`Yield per year, measured on ${fullDate(data.date)}.`;
  addEventListener("scroll", () => core.turn(-.5 - scrollY / 500), { passive: true });
}

// --- What inflation takes back ------------------------------------------------------------------

function showInflation() {
  const p = reference(data, "solana");
  const { inflation } = data.solana;
  const real = (1 + p.apy) / (1 + inflation) - 1;
  $("inflation-text").textContent = t`The first number is what ${p.name} pays out. But the network creates ${percent(inflation)} more SOL every year: part of what you earn only makes up for that.`;
  new IntersectionObserver(([e], observer) => {
    if (!e.isIntersecting) return;
    observer.disconnect();
    countTo($("shown-rate"), p.apy, percent);
    countTo($("real-rate"), real, percent);
    $("gauge").style.setProperty("--share", `${(real / p.apy) * 100}%`);
  }, { threshold: .3 }).observe($("gauge"));
}

// --- The demo: the core of “My staking” and a counter ----------------------------------------------------------

function showDemo({ wallets, prices }) {
  const summary = createSummary({ container: $("demo-core"), tabs: $("demo-tabs"), legend: $("demo-caption") });
  const show = () => {
    const converted = convert(prices);
    summary.show(wallets.map((w) => ({ ...w, name: tMessage(w.name) })), (w) => converted[w.currency]);
  };
  show();
  addEventListener("currency", show);
  addEventListener("scroll", () => summary.turn(-.5 - scrollY / 500), { passive: true });

  const origin = now();
  const apy = reference(data, "solana")?.apy ?? .05;
  const count = createCounter($("demo-counter"), 5);
  whileVisible($("demo-counter"), () => {
    count(estimatedValue(100 * (convert(data.prices).SOL ?? 0), apy, now() - origin));
  }, calm ? 1000 : 200);
}

// --- The ranking of validators -------------------------------------------------------------------------

function showRanking({ date, list }) {
  let criterion = "apy";
  const rankAgain = () => {
    const sorted = rankBy(list, criterion);
    const middle = sorted[Math.floor(sorted.length / 2)];
    // Without a validator of yours, the yellow row shows the middle one: something to compare the first ones with
    const marked = sorted.find((v) => v.mine) ?? { ...middle, id: "middle", name: t`Middle of the ranking`, guide: true };
    const found = search(sorted, $("search").value)?.slice(0, 6);
    const shown = found ?? (marked.rank > 5 ? [...sorted.slice(0, 5), marked] : sorted.slice(0, 6));
    reorderRows($("validator-list"), shown.map((v) => validatorRow(v, criterion, sorted[0][criterion])));
    $("validators-note").textContent = found?.length === 0 ? t`No validator by that name in the ranking.` : [
      t`${list.length} validators with more than 100,000 SOL`, date ? t`measured on ${fullDate(date)}` : "",
    ].filter(Boolean).join(", ") + ".";
  };
  choiceGroup($("criteria"), criteriaOf(list), criterion, (key) => { criterion = key; rankAgain(); });
  $("search").addEventListener("input", rankAgain);
  rankAgain();
}

// --- Simulation -------------------------------------------------------------------------------------

const CAPITAL = { solana: 100, ton: 5000, ethereum: 2, bitcoin: .1, tron: 20_000, hyperliquid: 100, dollars: 5000 };
let selected = "solana";
const curve = createChart($("simulation-chart"), {
  title: () => t`Simulated rewards, restaked or withdrawn`, formatX: monthsAndYears, stepsX: [3, 6, 12, 24, 60],
  formatY: (n) => currency(n, UNITS[selected]), formatAxis: (n) => axisLabel(n, UNITS[selected]),
});

function prepareSimulation(crypto) {
  selected = crypto;
  const apy = (data && reference(data, crypto)?.apy) || .05;
  createSettings($("settings"), { capital: CAPITAL[crypto], apy, monthlyDeposit: 0, years: 5 }, UNITS[crypto], showSimulation);
}

let settings = null; // the last ones, to write the amounts again in another currency
addEventListener("currency", () => showSimulation(settings));

function showSimulation(values) {
  settings = values;
  const r = simulate({ ...values, grossApy: values.apy, commission: 0 });
  const unit = UNITS[selected];
  const price = data && convert(data.prices)[unit];
  countTo($("result-gains"), r.gains, (n) => `+${currency(n, unit)}`);
  $("result-text").textContent = [
    price ? t`${money(r.gains * price)} at today’s price.` : "",
    t`${currency(r.gains - r.withdrawnGains, unit)} come from compound interest.`,
  ].join(" ");
  curve.show([
    { name: t`Rewards restaked`, crypto: selected, points: r.restaked },
    { name: t`Rewards withdrawn`, crypto: selected, points: r.withdrawn, guide: true },
  ]);
}

// --- The next reward -----------------------------------------------------------------------------------

function showEpoch() {
  // On the published site, the measurement is a few hours old: we extend the calculation up to now
  const { start, duration: length } = data.solana;
  const elapsed = (now() - start) % length;
  write($("final-title"), t`The last Solana reward landed ${duration(elapsed)} ago`);
  write($("final-text"), t`The next one arrives in ${duration(length - elapsed)}.`);
}

// --- Start -----------------------------------------------------------------------------------------------

choiceGroup($("currencies"), Object.entries(UNITS), selected, prepareSimulation);
prepareSimulation(selected);
try {
  [data] = await Promise.all([fetchPlatforms(), ready]);
  showCore();
  prepareSimulation(selected);
  if (data.solana) {
    showInflation();
    whileVisible($("final-title"), showEpoch, 20_000);
  }
  await Promise.all([fetchJson("demo.json").then(showDemo), fetchValidators().then(showRanking)]);
} catch (error) {
  console.error(error);
}
