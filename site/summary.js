// The core of your rewards: first everything you are staking, then what each crypto earned you.
import { createCore, label } from "./core-sample.js";
import { LOCALE, t } from "./language.js";
import { money, roundMoney } from "./money.js";
import {
  DAY, NAMES, UNITS, clamp, hideTooltip, choiceGroup, shortDate, duration, write, currency, showTooltip,
  percent, simplePercent,
} from "./tools.js";

const sum = (list, f) => list.reduce((total, x) => total + f(x), 0);

/** Four “Solana” wallets look alike: their validator tells them apart. */
export function nameOf(w) {
  const [account] = (w.accounts ?? []).filter((a) => !a.ended && a.validator).sort((a, b) => b.stake - a.stake);
  return account && w.name === NAMES[w.network] ? t`${w.name} with ${account.validator}` : w.name;
}

/** How far the epoch has gone, between 0 and 1, and in words. */
export function progress(network, now) {
  const share = clamp((now - network.start) / (network.end - network.start), 0, 1);
  return { share, text: share < 1 ? t`ends in ${duration(network.end - now)}` : t`over, ready to update` };
}

// How long a layer lasts depends on the history: enough layers to compare, and few enough to stay readable
const monthName = new Intl.DateTimeFormat(LOCALE, { month: "long" });
const SPANS = [
  { upTo: 20 * DAY, title: t`One layer per day`, best: t`your best day`, start: () => {}, name: shortDate },
  { upTo: 80 * DAY, title: t`One layer per week`, best: t`your best week`,
    start: (d) => d.setDate(d.getDate() - (d.getDay() + 6) % 7), name: (d) => t`week of ${shortDate(d)}` },
  { upTo: Infinity, title: t`One layer per month`, best: t`your best month`,
    start: (d) => d.setDate(1), name: (d) => monthName.format(d * 1000) },
];

/** Groups rewards by day, week or month. */
function byPeriod(gains) {
  const dates = gains.map((g) => g.date);
  const range = Math.max(...dates) - Math.min(...dates);
  const step = SPANS.find((d) => range < d.upTo);
  const amounts = new Map();
  for (const g of gains) {
    const day = new Date(g.date * 1000);
    day.setHours(0, 0, 0, 0);
    step.start(day);
    amounts.set(day / 1000, (amounts.get(day / 1000) ?? 0) + g.amount);
  }
  const periods = [...amounts].map(([start, amount]) => ({ start, amount })).sort((a, b) => a.start - b.start);
  return { step, periods: periods.slice(-13) };
}

/**
 * Sets up the core, its tabs and its caption.
 * show(wallets, priceOf): priceOf(w) gives the price in the chosen currency.
 * onView(network or "all"): after each drawing.
 */
export function createSummary({ container, tabs, legend }, onView = () => {}) {
  let view = "all"; // or a crypto
  let wallets = [], value = () => 0;
  let tooltips = new Map(); // key of the layer -> [title, lines]
  let layerNetwork = new Map();
  const core = createCore(container, {
    folds: .6,
    onLayer(key, x, y) {
      const tooltip = x !== undefined && tooltips.get(key);
      if (tooltip) showTooltip(x, y, ...tooltip); else hideTooltip();
    },
    onChoice(key) {
      if (!layerNetwork.has(key)) return;
      hideTooltip();
      switchTo(layerNetwork.get(key));
    },
  });
  const switchTo = (next) => { view = next; draw(); };

  const amountLabel = (figure, text) => {
    const e = label(figure, text);
    e.firstChild.classList.add("amount");
    return e;
  };

  function draw() {
    const byCrypto = Map.groupBy(wallets, (w) => w.network);
    // The biggest cryptos at the bottom, like foundations, and their addresses side by side
    const groups = [...byCrypto.values()].map((members) => members.toSorted((a, b) => value(b) - value(a)))
      .sort((a, b) => sum(b, value) - sum(a, value));
    const withGains = groups.map(([w]) => w.network).filter((n) => byCrypto.get(n).some((w) => w.gains.length));
    if (!withGains.includes(view)) view = "all";
    const shown = wallets.length === 1 ? withGains[0] ?? "all" : view; // a single address: nothing to split

    container.hidden = !wallets.length;
    tabs.hidden = wallets.length < 2 || !withGains.length;
    choiceGroup(tabs, [["all", t`All`], ...withGains.map((n) => [n, UNITS[n]])], shown, switchTo);
    if (wallets.length) {
      const text = shown === "all" ? showAll(groups) : showGains(shown, byCrypto.get(shown).flatMap((w) => w.gains));
      write(legend, text);
    }
    onView(shown);
  }

  /** One layer per address, with one label per crypto. If there is only one crypto, one label per address. */
  function showAll(groups) {
    const total = sum(wallets, value);
    const biggest = Math.max(...wallets.map(value));
    const keyOf = (w) => `address ${w.id}`;
    tooltips = new Map(wallets.map((w) => {
      const lines = [{ value: currency(w.value, w.currency), name: "" }, { value: money(value(w)), name: "" }];
      if (w.apy) lines.push({ value: `≈ ${money(value(w) * w.apy)}`, name: t`per year` }, { value: percent(w.apy), name: t`yield`, public: true });
      return [keyOf(w), [nameOf(w), lines]];
    }));
    layerNetwork = new Map(wallets.filter((w) => w.gains.length).map((w) => [keyOf(w), w.network]));

    const share = (n) => (n / total < .01 ? t`less than 1%` : n < total && n / total > .99 ? t`more than 99%` : simplePercent(Math.round((n / total) * 100) / 100));
    const nameGroup = (members) => {
      const n = sum(members, value);
      const number = members.length > 1 ? t`${members.length} addresses` : null;
      return amountLabel(roundMoney(n), [UNITS[members[0].network], share(n), number].filter(Boolean).join(", "));
    };
    core.show(groups.flatMap((members) => {
      let soFar = 0;
      const middle = members.find((w) => (soFar += value(w)) >= sum(members, value) / 2);
      return members.map((w) => ({
        key: keyOf(w), crypto: w.network, shade: .3,
        thickness: Math.max(value(w), biggest * .05), // a small share stays visible
        label: groups.length === 1 ? amountLabel(roundMoney(value(w)), `${nameOf(w)}, ${share(value(w))}`)
          : w === middle ? nameGroup(members) : null,
      }));
    }));
    return t`One layer per address. Click it to see what it earned.`;
  }

  /** One layer per day, week or month. */
  function showGains(network, gains) {
    const { step, periods } = byPeriod(gains);
    const keyOf = (p) => `${network} ${step.upTo} ${p.start}`;
    const latest = periods.at(-1);
    const best = periods.reduce((a, b) => (b.amount > a.amount ? b : a));
    const other = best === latest ? periods[0] : best;
    const amount = (p) => `${p.amount < 0 ? "" : "+"}${currency(p.amount, UNITS[network])}`;
    const text = (p) => (p === latest ? t`${step.name(p.start)}, so far` : p === best ? `${step.name(p.start)}, ${step.best}` : step.name(p.start));
    tooltips = new Map(periods.map((p) => [keyOf(p), [step.name(p.start), [{ value: amount(p), name: "" }]]]));
    layerNetwork = new Map();
    core.show(periods.map((p) => ({
      key: keyOf(p), crypto: network, shade: .22, thickness: Math.max(p.amount, best.amount * .06) || 1,
      label: p === latest || p === other ? amountLabel(amount(p), text(p)) : null,
    })));
    return step.title;
  }

  return {
    show(incoming, priceOf) {
      value = (w) => w.value * priceOf(w);
      wallets = incoming.filter(value);
      draw();
    },
    turn: core.turn,
  };
}
