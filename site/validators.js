// The ranking of Solana validators, on the home page and in “My staking”.
import { t, tMessage } from "./language.js";
import { el, integer, percent, simplePercent } from "./tools.js";

const approximate = (n) => (n < 256 ? t`fewer than 300` : `≈ ${integer(Number(n.toPrecision(2)))}`);

export const CRITERIA = {
  apy: {
    name: t`Yield`, title: t`Annual yield`, format: percent,
    note: t`Per year, commission already deducted.`,
  },
  stake: {
    name: t`SOL in the pool`, title: t`SOL delegated`, format: (n) => `${integer(n)} SOL`,
    note: t`Past a certain size, a smaller one is a better choice: it makes the network safer.`,
  },
  users: {
    name: t`Users`, title: t`Wallets`, format: approximate,
    note: t`Estimated from one wallet in 32, picked at random.`,
  },
  cautious: {
    name: t`Risk / yield`, title: t`Cautious yield`, format: percent,
    note: t`The yield you can count on 19 times out of 20.`,
  },
  roi: {
    name: t`ROI`, title: t`Total yield`, format: percent,
    note: t`Yield, plus the MEV bonus that Jito passes on to depositors.`,
  },
};

/** The criteria we were able to measure, for `choiceGroup`. */
export const criteriaOf = (list) => Object.entries(CRITERIA)
  .filter(([key]) => list.some((v) => v[key])).map(([key, { name }]) => [key, name]);

/** From best to worst, with the rank of each one. */
export function rankBy(list, criterion) {
  const sorted = [...list].sort((a, b) => (b[criterion] ?? 0) - (a[criterion] ?? 0));
  sorted.forEach((v, i) => { v.rank = i + 1; });
  return sorted;
}

export function search(list, text) {
  const query = text.trim().toLowerCase();
  return query ? list.filter((v) => v.name.toLowerCase().includes(query)) : null;
}

export const reasonsOf = (v) => v.reasons.map(tMessage).join(", ");

const rows = new Map();
/** The row of a validator is kept from one ranking to the next: its bar stretches instead of jumping. */
export function validatorRow(v, criterion, max) {
  let row = rows.get(v.id);
  if (!row) {
    row = el("li", { "data-crypto": "solana" }, el("span", { class: "rank" }), el("span", { class: "name" }),
      el("span", { class: "measure-bar" }, el("i"), el("strong")),
      el("span", { class: "number wide-only" }), el("span", { class: "wide-only" }, el("span")));
    row.key = v.id;
    rows.set(v.id, row);
  }
  const [rank, name, bar, commission, risk] = row.children;
  row.className = `row${v.mine || v.guide ? " mine" : ""}`;
  rank.textContent = v.rank;
  name.replaceChildren(v.name, v.mine ? el("small", {}, " ", t`(yours)`) : "");
  name.title = v.name;
  bar.lastChild.textContent = CRITERIA[criterion].format(v[criterion]);
  commission.textContent = simplePercent(v.commission);
  risk.firstChild.className = `risk ${v.risk}`;
  risk.firstChild.textContent = tMessage(v.risk);
  risk.title = reasonsOf(v) || t`No warning signs`;
  requestAnimationFrame(() => row.style.setProperty("--share", Math.max(.01, v[criterion] / max || 0)));
  return row;
}
