import { YEAR } from "./tools.js";

/**
 * Simulates staking month by month.
 * Compares restaked rewards (compound interest) with withdrawn rewards (simple interest).
 */
export function simulate({ capital, grossApy, commission, monthlyDeposit, years }) {
  const net = grossApy * (1 - commission);
  const monthly = (1 + net) ** (1 / 12) - 1;
  let compound = capital;
  let deposited = capital;
  let interest = 0;
  const restaked = [[0, 0]];
  const withdrawn = [[0, 0]];
  for (let months = 1; months <= years * 12; months++) {
    interest += deposited * monthly;
    compound = compound * (1 + monthly) + monthlyDeposit;
    deposited += monthlyDeposit;
    restaked.push([months, compound - deposited]);
    withdrawn.push([months, interest]);
  }
  return { final: compound, gains: compound - deposited, withdrawnGains: interest, restaked, withdrawn };
}

/** Estimated current value: the last sync, plus the interest earned since. */
export function estimatedValue(value, apy, seconds) {
  return value * (1 + (apy ?? 0)) ** (Math.max(0, seconds) / YEAR);
}
