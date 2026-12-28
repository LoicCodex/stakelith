// The sliders, in the simulations and in the documentation.
import { t } from "./language.js";
import { el, monthsAndYears, currency, percent } from "./tools.js";

const SIMULATION = [
  { key: "capital", name: t`Starting capital`, maskable: true, max: (v) => v.capital * 5, format: currency },
  { key: "apy", name: t`Yield per year`, max: (v) => Math.max(.12, v.apy * 2), step: .0005, format: percent },
  { key: "monthlyDeposit", name: t`Added each month`, maskable: true, max: (v) => v.capital / 5, format: currency },
  { key: "years", name: t`Duration`, min: 1, max: () => 20, step: 1, format: (v) => monthsAndYears(v * 12) },
];

/** A readable step, about 1/200 of the range: 0.05, 1, 25... */
function roundStep(max) {
  const raw = max / 200;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  return [1, 2.5, 5, 10].map((m) => m * magnitude).find((p) => p >= raw);
}

/** The sliders of the simulation. */
export function createSettings(container, values, unit, onChange) {
  createSliders(container, SIMULATION.map((s) => ({
    ...s, max: s.max(values), format: (v) => s.format(v, unit),
  })), values, onChange);
}

/** A series of sliders. `onChange(values)` is called right away, then at each move. */
export function createSliders(container, settings, values, onChange) {
  values = { ...values };
  container.replaceChildren(...settings.map((s) => {
    const slider = el("input", { type: "range", min: s.min ?? 0, max: s.max, step: s.step ?? roundStep(s.max) });
    slider.value = values[s.key];
    const ruler = el("span", { class: "ruler" }, slider);
    const output = el("output", { class: s.maskable ? "amount" : null });
    const read = () => {
      output.textContent = s.format(values[s.key]);
      ruler.style.setProperty("--filled", (values[s.key] - slider.min) / (slider.max - slider.min));
    };
    slider.addEventListener("input", () => {
      values[s.key] = Number(slider.value);
      read();
      onChange(values, true);
    });
    read();
    return el("label", { class: "setting" }, el("span", {}, s.name, output), ruler);
  }));
  onChange(values, false);
}
