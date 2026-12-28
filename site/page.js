// What all the pages share: the menu, the currency, the language, the colors and the table of contents.
import { store, stored } from "./data.js";
import { language, t } from "./language.js";
import { chooseCurrency, currentCurrency, listCurrencies } from "./money.js";

const root = document.documentElement;

const menu = document.getElementById("menu");
menu.addEventListener("click", () => {
  const open = document.body.classList.toggle("menu-open");
  menu.setAttribute("aria-expanded", open);
});

// The currency: the amounts change on the spot, and the page stays where it is
const currencies = document.getElementById("currency");
const showCurrency = () => {
  currencies.value = currentCurrency();
  currencies.previousElementSibling.textContent = currentCurrency();
};
listCurrencies().then(([frequent, others]) => {
  const options = (list) => list.map(([code, name]) => new Option(name, code));
  currencies.replaceChildren(...options(frequent), document.createElement("hr"), ...options(others));
  showCurrency();
});
currencies.addEventListener("change", () => chooseCurrency(currencies.value));
addEventListener("currency", showCurrency);

// The language: the browser's one at first, then the one you choose
const languages = document.getElementById("language");
languages.value = language;
languages.previousElementSibling.textContent = language;
languages.addEventListener("change", () => {
  store("stakelith:language", languages.value);
  location.reload();
});

// Light or dark: like the computer at first, then as you prefer
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const button = document.getElementById("theme");
const current = () => root.dataset.theme || (systemDark.matches ? "dark" : "light");

function applyColors() {
  button.title = button.ariaLabel = current() === "dark" ? t`Switch to light` : t`Switch to dark`;
  dispatchEvent(new Event("theme")); // the cores have their own colors to change
}
button.addEventListener("click", () => {
  root.dataset.theme = current() === "dark" ? "light" : "dark";
  store("stakelith:theme", root.dataset.theme);
  applyColors();
});
systemDark.addEventListener("change", applyColors);
applyColors();

// Brought back by the “Back” arrow, a page keeps the language, the colors and the currency from before the change
addEventListener("pageshow", (e) => {
  if (!e.persisted) return;
  if ((stored("stakelith:language") ?? language) !== language) return location.reload();
  root.dataset.theme = stored("stakelith:theme") ?? "";
  applyColors();
  const currency = stored("stakelith:currency") ?? currentCurrency();
  if (currency !== currentCurrency()) chooseCurrency(currency);
});

// The next page loads as soon as the mouse rests on its link
const speculation = document.createElement("script");
speculation.type = "speculationrules";
speculation.textContent = JSON.stringify({ prefetch: [{ where: { href_matches: "/*" }, eagerness: "moderate" }] });
document.head.append(speculation);

// The contents of a text page show where you are
const links = new Map([...document.querySelectorAll(".contents a")].map((a) => [a.hash.slice(1), a]));
if (links.size) {
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      for (const [id, link] of links) link.classList.toggle("here", id === e.target.id);
    }
  }, { rootMargin: "-20% 0px -70% 0px" });
  for (const id of links.keys()) observer.observe(document.getElementById(id));
}
