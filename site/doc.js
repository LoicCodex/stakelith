// The small laboratory of the documentation: move a slider, and the formulas follow.
import { fetchPlatforms } from "./data.js";
import { t } from "./language.js";
import { countTo, el, integer, percent, precisePercent } from "./tools.js";
import { createSliders } from "./sliders.js";

const SETTINGS = [
  { key: "rate", name: t`Reward per epoch`, min: .00002, max: .0005, step: .000001, format: precisePercent },
  { key: "epochs", name: t`Epochs per year`, min: 50, max: 730, step: 1, format: integer },
  { key: "inflation", name: t`SOL inflation`, max: .08, step: .0005, format: percent },
];

function compute({ rate, epochs, inflation }) {
  const compound = (1 + rate) ** epochs - 1;
  const results = { simple: rate * epochs, compound, real: (1 + compound) / (1 + inflation) - 1 };
  for (const [name, value] of Object.entries(results)) countTo(document.getElementById(`lab-${name}`), value, percent);
}

// A button to copy each command
for (const block of document.querySelectorAll("pre")) {
  const command = block.textContent.trim();
  const button = el("button", { type: "button" }, t`Copy`);
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(command);
    button.textContent = t`Copied`;
    setTimeout(() => { button.textContent = t`Copy`; }, 1500);
  });
  const frame = el("div", { class: "copyable" });
  block.replaceWith(frame);
  frame.append(block, button);
}

const prepare = (values) => createSliders(document.getElementById("lab-settings"), SETTINGS, values, compute);

prepare({ rate: .000144, epochs: 337, inflation: .035 });
try {
  // We start from the real figures of the moment
  const { solana } = await fetchPlatforms();
  if (solana) prepare({ rate: .000144, epochs: Math.round(solana.epochs_per_year), inflation: solana.inflation });
} catch (error) {
  console.warn(error.message);
}
