// The money: every amount is shown in the currency of your country at first, then in the one you choose.
// The prices arrive in euros. They are converted here, once, and all the amounts follow.
import { fetchPlatforms, store, stored } from "./data.js";
import { LOCALE } from "./language.js";

const KEY = "stakelith:currency";
const FREQUENT = ["EUR", "USD", "GBP", "CHF", "CAD", "AUD", "JPY", "CNY"];

let rates = { EUR: 1 }; // {currency: what one euro is worth}
let current, formats;
use("EUR");

/** The currency on display. */
export const currentCurrency = () => current;

function use(currency) {
  current = currency in rates ? currency : "EUR"; // no rate for it, or a country of the euro area
  const style = { style: "currency", currency: current, currencyDisplay: "narrowSymbol" };
  const usual = new Intl.NumberFormat(LOCALE, style);
  const symbol = usual.formatToParts(0).find((p) => p.type === "currency").value;
  // Nobody counts the hundredths of a yen or of a rupee
  const decimals = rates[current] > 50 ? 0 : usual.resolvedOptions().maximumFractionDigits;
  const format = (min, max, base = style) =>
    new Intl.NumberFormat(LOCALE, { ...base, minimumFractionDigits: min, maximumFractionDigits: max });
  const compact = (base) => new Intl.NumberFormat(LOCALE, { ...base, notation: "compact", maximumSignificantDigits: 3 });
  const axis = symbol.length > 1 ? {} : style; // “F CFA 1.25m” would not fit next to a chart: the number is enough
  formats = {
    decimals, format, growing: new Map(), full: format(decimals, decimals), round: format(0, 0), compact: compact(style),
    axis: format(0, decimals, axis), compactAxis: compact(axis),
  };
}

/** The currency of your country: its code starts with the one of the country, like USD in the US. */
function ofYourCountry() {
  const { region } = new Intl.Locale(navigator.language).maximize();
  return Object.keys(rates).find((currency) => currency.startsWith(region));
}

const loading = fetchPlatforms().then(({ exchange }) => {
  rates = { EUR: 1, ...exchange };
  use(stored(KEY) ?? ofYourCountry());
}).catch(console.error);

/** To wait for before showing an amount. In euros, there is no rate to wait for. */
export const ready = stored(KEY) === "EUR" ? Promise.resolve() : loading;

/** The currencies on offer, as [code, name]: the most frequent ones, then all the others. */
export async function listCurrencies() {
  await loading;
  const names = new Intl.DisplayNames(LOCALE, { type: "currency", fallback: "none" });
  const withName = (currency) => {
    const name = names.of(currency); // the browser may not know the latest ones yet
    return [currency, name ? `${name[0].toLocaleUpperCase(LOCALE)}${name.slice(1)} (${currency})` : currency];
  };
  const others = Object.keys(rates).filter((currency) => !FREQUENT.includes(currency)).map(withName);
  return [FREQUENT.filter((currency) => currency in rates).map(withName),
    others.sort(([, a], [, b]) => a.localeCompare(b, LOCALE))];
}

/** The pages listen to the “currency” event, to write their amounts again. */
export function chooseCurrency(currency) {
  store(KEY, currency);
  use(currency);
  dispatchEvent(new Event("currency"));
}

/** {SOL: 55.8, ...} in euros, turned into prices in the chosen currency. */
export function convert(prices) {
  // For the dollar, we follow the price of the USDC: 100 USDC are then worth exactly $100
  const rate = current === "USD" && prices.USD ? 1 / prices.USD : rates[current];
  return Object.fromEntries(Object.entries(prices).map(([crypto, price]) => [crypto, price * rate]));
}

// --- Writing an amount -----------------------------------------------------------------

export const money = (n) => formats.full.format(n);
export const compactMoney = (n) => formats.compact.format(n);
// Some currencies count everything in millions: from the first one, three digits are enough
export const shortMoney = (n) => (n < 1e6 ? money : compactMoney)(n);
export const roundMoney = (n) => (n < 1e6 ? formats.round : formats.compact).format(n); // without the cents
export const axisMoney = (n) => (n < 1e5 ? formats.axis : formats.compactAxis).format(n);

/** An amount that never stops growing: the usual decimals, then the next ones apart. */
export function splitAmount(amount, extraDecimals) {
  const { decimals, format, growing } = formats;
  if (!growing.has(extraDecimals)) {
    // One yen is worth less than one cent: its first decimals already move
    const all = Math.max(decimals, Math.round(2 + extraDecimals - Math.log10(rates[current])));
    growing.set(extraDecimals, format(all, all));
  }
  const parts = growing.get(extraDecimals).formatToParts(amount);
  const texts = parts.map((p) => p.value);
  const cut = parts.findIndex((p) => p.type === (decimals ? "fraction" : "decimal"));
  if (cut < 0) return [texts.join(""), ""];
  return [texts.slice(0, cut).join("") + texts[cut].slice(0, decimals), texts[cut].slice(decimals) + texts.slice(cut + 1).join("")];
}
