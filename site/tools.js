// Small functions shared by the whole site.
import { LOCALE, t } from "./language.js";
import { splitAmount } from "./money.js";

export const DAY = 86400;
export const YEAR = 365.25 * DAY;
export const NAMES = { solana: "Solana", ton: "TON", ethereum: "Ethereum", bitcoin: "Bitcoin", tron: "TRON", hyperliquid: "Hyperliquid", dollars: "Stablecoins" };
export const UNITS = { solana: "SOL", ton: "GRAM", ethereum: "ETH", bitcoin: "BTC", tron: "TRX", hyperliquid: "HYPE", dollars: "USD" };
export const COLORS = Object.fromEntries(Object.keys(NAMES).map((network) => [network, `var(--${network})`]));
export const PATTERNS = { solana: 1, ton: 2, ethereum: 3, bitcoin: 4, tron: 5, hyperliquid: 6, dollars: 7 }; // the rocks of core-sample.js

export const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
export const EASE = "cubic-bezier(.2, .8, .2, 1)"; // fast at the start, slow at the end
export const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
/** Brings a value closer to its target smoothly, whatever the number of frames per second. */
export const approach = (value, target, speed, dt) => value + (target - value) * (1 - Math.exp(-speed * dt));

// --- Writing numbers and dates ---------------------------------------------------------

const number = (options) => {
  const format = new Intl.NumberFormat(LOCALE, options);
  return (n) => format.format(n);
};
export const short = number({ maximumFractionDigits: 2 });
export const integer = number({ maximumFractionDigits: 0 });
export const compact = number({ notation: "compact", maximumSignificantDigits: 3 });
const decimals = number({ minimumFractionDigits: 2, maximumFractionDigits: 2 });
const precise = number({ minimumSignificantDigits: 3, maximumSignificantDigits: 3 });
const percent2 = number({ style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shortPercent = number({ style: "percent", maximumFractionDigits: 2 });
export const precisePercent = number({ style: "percent", maximumFractionDigits: 4 });

// A small gain keeps its useful digits: 0.0214 SOL and not 0.02 SOL
export const currency = (n, unit) => `${Math.abs(n) < 1 && n ? precise(n) : decimals(n)}\u00a0${unit}`;
/** The number on an axis: short, and in thousands as soon as it gets long. */
export const axisLabel = (n, unit) => `${n < 1e4 ? short(n) : compact(n)}\u00a0${unit}`;
export const percent = (n) => (n == null ? t`Not known yet` : percent2(n));
export const simplePercent = (n) => (n == null ? t`Not known` : shortPercent(n));

// 12 345,6 in French, 12,345.6 in English: each language has its own separators
const [, THOUSANDS] = new Intl.NumberFormat(LOCALE).formatToParts(12345.6).map((p) => p.value);

/** Reads a number typed by hand. “1.200” is one thousand two hundred in German, and one point two in English. */
export function parseNumber(text) {
  const thousands = new RegExp(`^[1-9]\\d{0,2}(\\${THOUSANDS}\\d{3})+(?!\\d)`);
  return Number(text.replace(/\s/g, "").replace(thousands, (n) => n.replaceAll(THOUSANDS, "")).replace(",", "."));
}

const date = (options) => (s) => new Date(s * 1000).toLocaleDateString(LOCALE, options);
export const shortDate = date({ day: "numeric", month: "short" });
export const longDate = date({ day: "numeric", month: "long" });
export const fullDate = date({ day: "numeric", month: "long", year: "numeric" });

export function duration(seconds) {
  const minutes = Math.max(0, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  return hours ? t`${hours} h ${String(minutes % 60).padStart(2, "0")} min` : `${minutes}\u00a0min`;
}

export function monthsAndYears(months) {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return [
    years && (years === 1 ? t`1 year` : t`${years} years`),
    rest && (rest === 1 ? t`1 month` : t`${rest} months`),
  ].filter(Boolean).join(" ") || t`Start`;
}

// --- Building the page -----------------------------------------------------------------

/** Creates an element. The text goes through textContent: nothing is read as HTML. */
export function el(tag, attributes = {}, ...children) {
  return fill(document.createElement(tag), attributes, children);
}

export function svg(tag, attributes = {}, ...children) {
  return fill(document.createElementNS("http://www.w3.org/2000/svg", tag), attributes, children);
}

function fill(element, attributes, children) {
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith("--")) element.style.setProperty(name, value);
    else if (value != null) element.setAttribute(name, value);
  }
  element.append(...children.filter((e) => e != null));
  return element;
}

export function table(columns, rows) {
  const classOf = (c) => (c.number ? "number" : null);
  return el("table", {},
    el("thead", {}, el("tr", {}, ...columns.map((c) => el("th", { class: classOf(c), scope: "col" }, c.title)))),
    el("tbody", {}, ...rows.map((row) => el("tr", {}, ...columns.map((c) => {
      const content = c.value(row);
      return el("td", { class: classOf(c) }, c.maskable ? el("span", { class: "amount" }, content) : content);
    })))));
}

/** A row of buttons with only one pressed at a time. choices: [[value, text], ...] */
export function choiceGroup(container, choices, current, onChoice) {
  const signature = JSON.stringify(choices);
  container.onChoice = onChoice;
  // The same buttons stay in place: the one just pressed keeps the keyboard focus and its animation
  if (container.signature !== signature) {
    container.signature = signature;
    container.replaceChildren(...choices.map(([value, text]) => {
      const button = Object.assign(el("button", { type: "button" }, text), { value });
      button.addEventListener("click", () => {
        press(container, value);
        container.onChoice(value);
      });
      return button;
    }));
  }
  press(container, current);
}

/** Presses a button. The black block glides to it from the previous one. */
function press(container, value) {
  const before = container.querySelector('[aria-pressed="true"]');
  for (const b of container.children) b.setAttribute("aria-pressed", b.value === String(value));
  const after = container.querySelector('[aria-pressed="true"]');
  if (calm || !before || !after || before === after) return;
  const [from, to] = [before.getBoundingClientRect(), after.getBoundingClientRect()];
  if (!to.width) return;
  const origin = `translate(${from.left - to.left}px, ${from.top - to.top}px) scaleX(${from.width / to.width})`;
  after.animate([{ transform: origin }, { transform: "none" }], { duration: 280, easing: EASE, pseudoElement: "::after" });
}

// --- Animating -------------------------------------------------------------------------

/**
 * Prepares an animation: `draw(dt)` is called again as long as it returns true, then everything stops.
 * Never more than 60 frames per second: a gaming screen asks for 280, for nothing.
 * Returns the function that starts it again.
 */
export function animationLoop(draw) {
  let request = 0, before = 0;
  const frame = (now) => {
    request = 0;
    const dt = (now - before) / 1000;
    if (dt < .014) return restart();
    before = now;
    if (draw(dt > .1 ? 1 / 60 : dt)) restart();
  };
  const restart = () => { request ||= requestAnimationFrame(frame); };
  return restart;
}

/** Rolls a number from the value on display to the new one. */
export function countTo(element, value, format) {
  element.value ??= 0;
  Object.assign(element, { goal: value, format });
  if (calm || element.value === value || document.hidden) {
    element.value = value;
    write(element, format(value));
    return;
  }
  element.roll ??= animationLoop((dt) => {
    const done = Math.abs(element.goal - element.value) <= Math.abs(element.goal) * 2e-4;
    element.value = done ? element.goal : approach(element.value, element.goal, 9, dt);
    write(element, element.format(element.value));
    return !done;
  });
  element.roll();
}

/** Changes a text only if it is different: otherwise the browser has nothing to redo. */
export function write(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

/** Shrinks a line of figures just enough for the screen: “IRR 41,046,077,600” is longer than “€18,910”. */
export function fit(element) {
  element.style.setProperty("--squeeze", 1);
  element.style.setProperty("--squeeze", element.clientWidth / element.scrollWidth || 1);
}

/** Sets up a counter that never stops growing. Returns the function that writes an amount in it. */
export function createCounter(element, extraDecimals) {
  const [big, small] = [document.createTextNode(""), el("small")];
  element.append(big, small);
  addEventListener("resize", () => fit(element));
  let shape = "";
  return (amount) => {
    const [start, tail] = amount == null ? ["…", ""] : splitAmount(amount, extraDecimals);
    write(big, start);
    write(small, tail);
    // All the digits have the same width: there is something to measure only when their number changes
    const newShape = (start + tail).replace(/\d/g, "0");
    if (newShape !== shape) fit(element);
    shape = newShape;
  };
}

/**
 * Replaces the rows of a list by sliding them to their new place.
 * A row is recognized from one time to the next by its `key` property.
 */
export function reorderRows(list, rows) {
  const before = new Map([...list.children].map((row) => [row.key, row.getBoundingClientRect().top]));
  list.replaceChildren(...rows);
  if (calm) return;
  const smoothly = { duration: 550, easing: EASE };
  rows.forEach((row, i) => {
    const gap = before.has(row.key) ? before.get(row.key) - row.getBoundingClientRect().top : null;
    if (gap === null) {
      row.animate([{ opacity: 0, transform: "translateY(24px)" }, {}], { ...smoothly, delay: i * 25, fill: "backwards" });
    } else if (gap) {
      row.animate([{ transform: `translateY(${gap}px)` }, {}], smoothly);
    }
  });
}

// --- The tooltip --------------------------------------------------------------------------

const tooltip = el("div", { id: "tooltip", class: "tooltip" });
tooltip.hidden = true;
document.body.append(tooltip);
let content = "", size = {};

/** Shows a tooltip near a point of the screen. lines: [{value, name, crypto}] */
export function showTooltip(x, y, title, rows) {
  tooltip.hidden = false;
  const next = JSON.stringify([title, rows]);
  if (next !== content) {
    content = next;
    tooltip.replaceChildren(
      el("p", {}, title),
      ...rows.map((row) => el("p", {}, el("strong", { class: row.public ? null : "amount" }, row.value),
        el("span", row.crypto ? { class: "key", "data-crypto": row.crypto } : {}, row.name))),
    );
    size = tooltip.getBoundingClientRect();
  }
  // As long as the content does not change, following the mouse only costs a move
  const left = x + 16 + size.width > innerWidth ? x - 16 - size.width : x + 16;
  const top = Math.max(8, Math.min(y - size.height / 2, innerHeight - size.height - 8));
  tooltip.style.transform = `translate(${Math.round(Math.max(8, left))}px, ${Math.round(top)}px)`;
}

export function hideTooltip() {
  tooltip.hidden = true;
}
