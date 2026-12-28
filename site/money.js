// The money: every amount is shown in the currency of your country at first, then in the one you choose.
// The prices arrive in euros. They are converted here, once, and all the amounts follow.
import { fetchPlatforms, store, stored } from "./data.js";
import { LOCALE, capitalize } from "./language.js";

const KEY = "stakelith:currency";
const FREQUENT = ["EUR", "USD", "GBP", "CHF", "CAD", "AUD", "JPY", "CNY"];
// The countries that share a currency. The code of the others starts with the one of their country, like JPY
const SHARED = {
  EUR: "AD AT BE BG CY DE EE ES FI FR GR HR IE IT LT LU LV MC ME MT NL PT SI SK SM VA XK", USD: "EC FM MH PR PW SV TL",
  XOF: "BF BJ CI GW ML NE SN TG", XAF: "CF CG CM GA GQ TD", XCD: "AG DM GD KN LC VC", XCG: "CW SX", XPF: "NC PF WF",
  AUD: "KI NR TV", CHF: "LI", DKK: "FO GL", GBP: "GG IM JE", ILS: "PS", MAD: "EH", NZD: "CK NU",
};
const NICKNAMES = { USD: "USA", GBP: "UK" };
const countriesOf = (currency) => [...(SHARED[currency]?.split(" ") ?? []), currency.slice(0, 2)];

let rates = { EUR: 1 }; // {currency: what one euro is worth}
let current, formats;
use("EUR");

/** The currency on display. */
export const currentCurrency = () => current;

function use(currency) {
  current = currency in rates ? currency : "EUR"; // without its rate, the amounts stay in euros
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

function ofYourCountry() {
  const { region } = new Intl.Locale(navigator.language).maximize();
  return [...Object.keys(SHARED), ...Object.keys(rates)].find((currency) => countriesOf(currency).includes(region));
}

const loading = fetchPlatforms().then(({ exchange }) => {
  rates = { EUR: 1, ...exchange };
  use(stored(KEY) ?? ofYourCountry());
}).catch(console.error);

/** To wait for before showing an amount. In euros, there is no rate to wait for. */
export const ready = stored(KEY) === "EUR" ? Promise.resolve() : loading;

/** The choices of the menu: the most frequent currencies, then all the others. Their countries help to find them. */
export function listCurrencies() {
  const [names, countries] = ["currency", "region"].map((type) => new Intl.DisplayNames(LOCALE, { type, fallback: "none" }));
  const describe = (currency) => {
    const places = countriesOf(currency).map((country) => countries.of(country));
    // The browser may not know the name of the latest ones yet: their country will do
    return { value: currency, code: currency, name: capitalize(names.of(currency) ?? places[0]),
      nickname: NICKNAMES[currency], places: places.join(" ") };
  };
  const others = Object.keys(rates).filter((currency) => !FREQUENT.includes(currency)).map(describe);
  return [FREQUENT.filter((currency) => currency in rates).map(describe),
    others.sort((a, b) => a.name.localeCompare(b.name, LOCALE))];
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
