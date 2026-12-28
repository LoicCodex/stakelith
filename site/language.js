// The languages. The whole site is written in English, in the pages and in the scripts.
// languages/fr.json, for example, gives the French translation of each English sentence.

const root = document.documentElement;
export const language = root.lang; // chosen by boot.js

/** How to write numbers and dates. */
export const LOCALES = { en: "en-GB", fr: "fr-FR", es: "es-ES", de: "de-DE", it: "it-IT", pt: "pt-PT" };
export const LOCALE = LOCALES[language];
export const capitalize = (text) => text[0].toLocaleUpperCase(LOCALE) + text.slice(1);

const { texts = {}, messages = {} } = await Promise.resolve(window.translations).catch(() => null) ?? {};
const simplify = (sentence) => sentence.replace(/\s+/g, " ").trim();
const translate = (sentence) => texts[simplify(sentence)] ?? sentence; // a forgotten translation stays in English

/**
 * The sentence in the chosen language: t`Ends in ${duration}` looks up “Ends in {0}”, then puts the duration back.
 */
export const t = (pieces, ...values) => tElements(pieces, ...values).join("");

/** Same thing, but the values can be elements of the page. Returns the list of pieces. */
export function tElements(pieces, ...values) {
  const sentence = pieces.reduce((start, next, i) => `${start}{${i - 1}}${next}`);
  return translate(sentence).split(/\{(\d)\}/).map((piece, i) => (i % 2 ? values[piece] : piece));
}

/** A message from the Python program arrives with its values already inside: we first find its sentence again. */
export function tMessage(message) {
  if (messages[message]) return messages[message];
  for (const [sentence, translation] of Object.entries(messages)) {
    const pattern = sentence.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\d\}/g, "(.+?)");
    const values = simplify(message).match(new RegExp(`^${pattern}$`))?.slice(1);
    if (values) return translation.replace(/\{(\d)\}/g, (_, i) => tMessage(values[i]));
  }
  return message;
}

// --- Texts written in the pages --------------------------------------------------------------------

const SILENT = "script, style, svg, pre, code, select, [translate='no']"; // nothing to translate in there

/** “See <a>the demo</a>” is looked up as “See <0>the demo</0>”: the link stays the one of the page. */
function toSentence(element, tags) {
  return [...element.childNodes].map((n) => {
    if (n.nodeType === Node.TEXT_NODE) return n.data;
    if (n.nodeType !== Node.ELEMENT_NODE) return "";
    const index = tags.push(n) - 1;
    const inside = n.matches(SILENT) ? "" : toSentence(n, tags);
    return inside.trim() ? `<${index}>${inside}</${index}>` : `<${index}/>`;
  }).join("");
}

/** The reverse: puts the elements of the page back into the translated sentence, in place of their numbers. */
function toElements(sentence, tags) {
  const stack = [[]];
  for (const piece of sentence.split(/(<\/?\d+\/?>)/)) {
    const [, closing, index, empty] = piece.match(/^<(\/?)(\d+)(\/?)>$/) ?? [];
    if (!index) stack.at(-1).push(piece);
    else if (empty) stack.at(-1).push(tags[index]);
    else if (closing) {
      tags[index].replaceChildren(...stack.pop());
      stack.at(-1).push(tags[index]);
    } else stack.push([]);
  }
  return stack[0];
}

function translateElement(element) {
  if (element.matches(SILENT)) return;
  const hasText = [...element.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim());
  if (!hasText) return [...element.children].forEach(translateElement);
  const tags = [];
  const sentence = texts[simplify(toSentence(element, tags))];
  if (sentence) element.replaceChildren(...toElements(sentence, tags));
}

if (language !== "en") {
  document.title = translate(document.title);
  for (const name of ["placeholder", "title", "aria-label", "alt"]) {
    for (const element of document.querySelectorAll(`[${name}]`)) element.setAttribute(name, translate(element.getAttribute(name)));
  }
  translateElement(document.body);
  root.classList.add("translated");
}
