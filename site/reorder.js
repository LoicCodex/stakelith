// Reordering cards by dragging them: with the mouse, a finger, or the arrow keys.
import { EASE, animationLoop, calm } from "./tools.js";

const THRESHOLD = 5; // below that, the hand just trembled
const NEAR_TOP = 130, NEAR_BOTTOM = 90; // near the edges of the screen, the page scrolls by itself
const smoothly = { duration: 350, easing: EASE };

/**
 * Makes the cards of `list` movable. They are grabbed by their `.handle`, or by their `.heading` with a mouse.
 * onReorder(card) is called when the order has changed. Returns a function: true during a drag.
 */
export function makeSortable(list, onReorder) {
  let held = null; // the card being held, and what it takes to put it back where it was

  /**
   * Moves the card to position `index`. The others make room and it never leaves the page: it keeps the
   * mouse and the keyboard.
   */
  function put(card, index) {
    const cards = [...list.children], here = cards.indexOf(card);
    const before = cards.map((c) => c.getBoundingClientRect());
    if (index > here) card.before(...cards.slice(here + 1, index + 1));
    else card.after(...cards.slice(index, here));
    cards.forEach((c, i) => { if (c !== held?.card) slideFrom(c, before[i]); });
  }

  function slideFrom(card, before) {
    card.getAnimations().forEach((a) => a.cancel());
    const { left, top } = card.getBoundingClientRect();
    const [x, y] = [before.left - left, before.top - top];
    if (calm || (!x && !y)) return null;
    return card.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], smoothly);
  }

  // --- Mouse and finger --------------------------------------------------------------------------

  list.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest(e.pointerType === "touch" ? ".handle" : ".handle, .heading");
    if (!handle || e.button || list.children.length < 2 || e.target.closest("button:not(.handle)")) return;
    const card = [...list.children].find((c) => c.contains(handle));
    const frame = card.getBoundingClientRect();
    held = {
      card, lifted: false, order: [...list.children], origin: [e.clientX, e.clientY], pointer: [e.clientX, e.clientY],
      gap: [e.clientX - frame.left, e.clientY - frame.top],
    };
    list.setPointerCapture(e.pointerId);
  });

  list.addEventListener("pointermove", (e) => {
    if (!held) return;
    held.pointer = [e.clientX, e.clientY];
    if (!held.lifted) {
      if (Math.hypot(e.clientX - held.origin[0], e.clientY - held.origin[1]) < THRESHOLD) return;
      held.lifted = true;
      held.card.classList.add("held");
      roll();
    }
    followPointer();
  });

  function followPointer() {
    const { card, pointer, gap } = held;
    const frame = list.getBoundingClientRect();
    const [x, y] = [pointer[0] - frame.left, pointer[1] - frame.top];
    // You have to go well inside another card: at the edge, they would keep swapping places
    const inside = (c) => Math.abs(x - c.offsetLeft - c.offsetWidth / 2) < c.offsetWidth * .3
      && Math.abs(y - c.offsetTop - c.offsetHeight / 2) < c.offsetHeight * .3;
    const target = [...list.children].findIndex((c) => c !== card && inside(c));
    if (target >= 0) put(card, target);
    card.style.transform = `translate(${x - gap[0] - card.offsetLeft}px, ${y - gap[1] - card.offsetTop}px)`;
  }

  const roll = animationLoop(() => {
    if (!held?.lifted) return false;
    const y = held.pointer[1];
    const step = y < NEAR_TOP ? (y - NEAR_TOP) / 6 : y > innerHeight - NEAR_BOTTOM ? (y - innerHeight + NEAR_BOTTOM) / 4 : 0;
    if (step) {
      scrollBy({ top: step, behavior: "instant" });
      followPointer();
    }
    return true;
  });

  function release(cancelled) {
    if (!held) return;
    const { card, lifted, order } = held;
    const before = card.getBoundingClientRect();
    if (lifted && cancelled) put(card, order.indexOf(card));
    held = null;
    if (!lifted) return;
    card.style.transform = "";
    const landing = slideFrom(card, before);
    // It stays above the others until it has landed
    Promise.resolve(landing?.finished).catch(() => {}).then(() => { if (held?.card !== card) card.classList.remove("held"); });
    if (order.some((c, i) => c !== list.children[i])) onReorder(card);
  }
  list.addEventListener("pointerup", () => release(false));
  list.addEventListener("pointercancel", () => release(true));

  // --- Keyboard ------------------------------------------------------------------------------------

  addEventListener("keydown", (e) => {
    if (e.key === "Escape") return release(true);
    const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    const handle = direction && !held && e.target.closest?.(".handle");
    const card = handle && [...list.children].find((c) => c.contains(handle));
    if (!card) return;
    e.preventDefault();
    const index = [...list.children].indexOf(card) + direction;
    if (index < 0 || index >= list.children.length) return;
    put(card, index);
    card.scrollIntoView({ block: "nearest" });
    onReorder(card);
  });

  return () => Boolean(held?.lifted);
}
