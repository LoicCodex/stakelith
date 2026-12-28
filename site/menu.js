// The small lists that open under a button: the currencies, the languages, the other cryptos.
import { clamp, el } from "./tools.js";

// “etats unis” finds “États-Unis”: we compare without accents, capitals or hyphens
const simplify = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const wordsOf = (...texts) => ` ${simplify(texts.filter(Boolean).join(" "))}`;

/**
 * Attaches a list to a button.
 * read(): groups of choices { value, code, name, nickname, places }, the most useful first. The last two only help the search.
 * current(): the value already chosen. choose(value): what to do with a new one.
 * texts: { search, nothing }, what the search field says, if the list is long enough to need one.
 */
export function createMenu(button, { read, current, choose, texts }) {
  const list = el("ul", { id: `${button.id}-list`, role: "listbox", tabindex: texts ? -1 : 0 });
  const field = texts && el("input", {
    role: "combobox", "aria-controls": list.id, "aria-expanded": true, "aria-autocomplete": "list", "aria-label": texts.search,
    placeholder: texts.search, autocomplete: "off", spellcheck: false, enterkeyhint: "done",
  });
  const nothing = texts && el("p", {}, texts.nothing);
  const panel = el("div", { class: "menu", popover: "auto" }, field, list, nothing);
  button.after(panel);
  button.popoverTargetElement = panel; // the browser opens it, and closes it with Esc or with a click elsewhere
  button.setAttribute("aria-haspopup", "listbox");
  // On a phone, the keyboard would hide the list: it only comes if we touch the field
  (field && matchMedia("(hover: hover)").matches ? field : list).autofocus = true;

  let groups = [];
  let active = null; // the row that Enter would choose

  function point(row) {
    active?.removeAttribute("data-active");
    active = row;
    active?.setAttribute("data-active", "");
    (field ?? list).setAttribute("aria-activedescendant", active?.id ?? "");
  }

  /** “franc” finds the francs, then the euro because of France. Without a search, the groups stay as they are. */
  function search() {
    const typed = simplify(field?.value ?? "");
    if (!typed) return groups;
    const has = (words) => typed.split(" ").every((start) => words.includes(` ${start}`));
    const found = groups.flat().filter((c) => has(c.names + c.places));
    return [found.filter((c) => has(c.names)), found.filter((c) => !has(c.names))];
  }

  function show() {
    const found = search();
    list.replaceChildren(...found.flatMap((group) => group.map(({ value, code, name, lang }, place) =>
      el("li", { id: `${button.id}-${value}`, role: "option", "aria-selected": value === current(), "data-value": value,
        class: place ? null : "first", lang }, el("b", {}, code), el("span", {}, name)))));
    if (nothing) nothing.hidden = list.hasChildNodes();
    point(list.querySelector(found === groups ? '[aria-selected="true"]' : "li") ?? list.firstChild);
    active?.scrollIntoView({ block: "center" });
  }

  function pick(row) {
    if (!row) return;
    panel.hidePopover();
    if (row.ariaSelected !== "true") choose(row.dataset.value);
  }

  panel.addEventListener("beforetoggle", (e) => {
    const open = e.newState === "open";
    button.setAttribute("aria-expanded", open);
    if (!open) return;
    groups = read().map((group) => group.map((c) => ({ ...c, names: wordsOf(c.code, c.name, c.nickname), places: wordsOf(c.places) })));
    if (field) field.value = "";
    show();
    requestAnimationFrame(() => active?.scrollIntoView({ block: "center" })); // a list that is still closed can't scroll
    // Under the header, the list hangs from its line, on the right. Elsewhere, it hangs from its button and follows the page
    const header = button.closest("header");
    const { left, right, bottom } = button.getBoundingClientRect();
    panel.style.setProperty("--top", `${header ? header.getBoundingClientRect().bottom : bottom + scrollY}px`);
    panel.style.setProperty("--side", `${header ? document.documentElement.clientWidth - right : left}px`);
  });

  field?.addEventListener("input", show);
  list.addEventListener("click", (e) => pick(e.target.closest("li")));
  list.addEventListener("pointermove", (e) => {
    const row = e.target.closest("li");
    if (row && row !== active) point(row);
  });
  panel.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    const rows = [...list.children];
    const place = rows.indexOf(active);
    const next = { ArrowDown: place + 1, ArrowUp: place - 1, PageDown: place + 8, PageUp: place - 8 }[e.key];
    if (e.key === "Tab") return panel.hidePopover(); // the focus goes back to the button, then to what follows it
    if (next !== undefined) {
      point(rows[clamp(next, 0, rows.length - 1)]);
      active?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" || (e.key === " " && !field)) pick(active);
    else return;
    e.preventDefault();
  });
}
