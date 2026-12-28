// The staking platforms of each crypto, ranked by measured yield or by size.
import { createCore, label } from "./core-sample.js";
import { fetchPlatforms } from "./data.js";
import { t, tMessage } from "./language.js";
import { compactMoney, convert, ready } from "./money.js";
import { NAMES, UNITS, choiceGroup, compact, fullDate, el, percent, reorderRows } from "./tools.js";

const $ = (id) => document.getElementById(id);

const INTROS = {
  solana: t`Directly with a validator, your SOL stays yours. With a pool, you get a token you can resell at any time.`,
  ton: t`Gram (GRAM) is the former Toncoin. Pools give you a token that gains value with every cycle.`,
  ethereum: t`Staking alone takes 32 ETH. These platforms pool deposits and give you a token that follows the rewards.`,
  tron: t`Your TRX vote for a representative, who passes on part of what it earns. Unlocking takes 14 days.`,
  hyperliquid: t`Your HYPE is entrusted to a validator, and rewards restake themselves every day. Allow 7 days to get it back.`,
  dollars: t`This is not staking: you lend your dollars. The rate changes every day, and you also depend on the company that issues USDT or USDC.`,
  bitcoin: t`Bitcoin has no staking. These services put your BTC to work elsewhere, for a small reward and a very real risk.`,
};
const TITLES = { ethereum: t`Stake ETH`, hyperliquid: t`Staking HYPE`, dollars: t`Lending dollars` };
const SORTINGS = { apy: t`Yield`, total: t`Size` };

let data = null;
let network = NAMES[location.hash.slice(1)] ? location.hash.slice(1) : "solana";
let sorting = "apy";
const rows = new Map(); // id of the platform -> its row in the table

// The core and the table answer each other: passing over a layer lights up its row, and the other way round
const core = createCore($("core"), {
  onLayer: (key) => { for (const [id, row] of rows) row.classList.toggle("hovered", id === key); },
  onChoice: (key) => rows.get(key).scrollIntoView({ block: "center" }),
});

function select(next) {
  network = next;
  history.replaceState(null, "", `#${network}`);
  $("crypto-name").textContent = TITLES[network] ?? t`Stake ${UNITS[network]}`;
  $("crypto-intro").textContent = INTROS[network];
  render();
}

const apyOf = (p) => p.apy ?? p.advertised;

function render() {
  if (!data) return;
  const list = data.list.filter((p) => p.network === network);
  const value = (p) => (sorting === "apy" ? apyOf(p) : p.total) ?? -1;
  list.sort((a, b) => value(b) - value(a));
  const max = Math.max(...list.map((p) => apyOf(p) ?? 0), 1e-9);
  reorderRows($("list"), list.map((p) => renderRow(p, (apyOf(p) ?? 0) / max)));

  const measured = list.filter((p) => value(p) > 0);
  const thickest = Math.max(...measured.map(value));
  const withLabel = new Set(measured.slice(0, 8)); // beyond that, the labels would leave the drawing
  // Aave lends USDT and USDC: the token then says which row we are talking about
  const nameOf = (p) => (list.filter((q) => q.name === p.name).length > 1 ? `${p.name} ${p.token}` : p.name);
  core.show(measured.reverse().map((p) => ({
    // A small platform keeps a visible layer
    key: p.id, crypto: network, shade: .3, thickness: Math.max(value(p), thickest * .03),
    label: withLabel.has(p) ? label(sorting === "apy" ? percent(value(p)) : `${compact(p.total)}\u00a0${UNITS[network]}`,
      sorting === "apy" && p.apy == null ? t`${nameOf(p)}, advertised` : nameOf(p)) : null,
  })));
}

function renderRow(p, share) {
  if (!rows.has(p.id)) {
    const row = el("li", { class: "row", "data-crypto": p.network },
      el("span", { class: "name" }, el("a", { href: p.site, target: "_blank", rel: "noopener noreferrer" }, p.name),
        p.token ? ` ${p.token}` : "", el("small", {}, tMessage(p.note))),
      el("span", { class: "measure-bar" }, el("i"), el("strong")),
      el("span", { class: "number wide-only" }), el("span", { class: "number wide-only" }));
    row.key = p.id;
    row.addEventListener("pointerenter", () => core.select(p.id));
    row.addEventListener("pointerleave", () => core.select(null));
    rows.set(p.id, row);
  }
  const row = rows.get(p.id);
  const [, bar, total, period] = row.children;
  const price = convert(data.prices)[UNITS[p.network]];
  bar.lastChild.textContent = apyOf(p) == null ? t`Unknown` : percent(apyOf(p));
  total.replaceChildren(p.total ? `${compact(p.total)}\u00a0${UNITS[p.network]}` : t`Unknown`,
    p.total && price ? el("small", {}, el("br"), compactMoney(p.total * price)) : "");
  period.textContent = p.apy == null ? t`advertised` : p.days > 1 ? t`${p.days} days` : t`1 epoch`;
  row.style.setProperty("--share", share);
  return row;
}

choiceGroup($("coins"), Object.entries(NAMES), network, select);
for (const button of $("coins").children) button.dataset.crypto = button.value;
choiceGroup($("sorting"), Object.entries(SORTINGS), sorting, (key) => { sorting = key; render(); });
select(network);
addEventListener("currency", render);

async function load() {
  try {
    [data] = await Promise.all([fetchPlatforms(), ready]);
    render();
    const date = fullDate(data.date);
    $("measure-date").textContent = [
      data.running ? t`Measuring now. The numbers shown date from ${date}.` : t`Measured on ${date}.`,
      t`“Advertised”: the platform publishes nothing we can measure. Past yields promise nothing.`,
    ].join(" ");
    if (data.running) setTimeout(load, 2000);
  } catch (error) {
    console.error(error);
    $("measure-date").textContent = t`The numbers could not be loaded. Reload the page.`;
  }
}
load();
