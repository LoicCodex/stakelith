// The maths of the tracker, the same as in staking/calculations.py. Rates are fractions: 0.05 means 5%.

const SECONDS_PER_YEAR = 365.25 * 24 * 3600;

export const sum = (numbers) => numbers.reduce((total, n) => total + n, 0);

/** (1 + r)^n - 1: we earn interest on the interest. */
export const compoundApy = (rate, periodsPerYear) => (1 + rate) ** periodsPerYear - 1;

/** Yield once the dilution due to the new coins is taken out. */
export const realApy = (apy, inflation) => (1 + apy) / (1 + inflation) - 1;

/**
 * Annual yield of a rate that grows, from [date, rate] pairs.
 *
 * If rate(t) = rate(0) * e^(k*t), then ln(rate) is a straight line of slope k.
 * We find k with the least squares method.
 */
export function measuredApy(points) {
  if (points.length < 2) return null;
  const x = points.map(([date]) => (date - points[0][0]) / SECONDS_PER_YEAR);
  const y = points.map(([, rate]) => Math.log(rate));
  const [mx, my] = [sum(x) / x.length, sum(y) / y.length];
  const variance = sum(x.map((a) => (a - mx) ** 2));
  if (!variance) return null;
  return Math.exp(sum(x.map((a, i) => (a - mx) * (y[i] - my))) / variance) - 1;
}

/** The day of a date, in the visitor's time zone: “2026-12-28”. */
export function day(date) {
  const d = new Date(date * 1000);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}
