// Writes amounts outside a browser, the way site/money.js shows them:
// node money.mjs '{"language": "fr", "browser": "fr-FR", "stored": null, "platforms": {...}, "amount": 1234.5678901}'
const { language, browser, stored, platforms, amount } = JSON.parse(process.argv[2]);
const saved = new Map([["stakelith:currency", stored]]);
const world = {
  document: {
    documentElement: { lang: language, classList: { contains: () => true, add() {} } },
    body: { matches: () => true }, title: "", querySelectorAll: () => [],
  },
  window: {},
  navigator: { language: browser },
  localStorage: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
  fetch: async () => Response.json(platforms),
};
for (const [name, value] of Object.entries(world)) Object.defineProperty(globalThis, name, { value });

const m = await import("../site/money.js");
await m.ready;
console.log(JSON.stringify({
  currency: m.currentCurrency(),
  prices: m.convert(platforms.prices),
  money: m.money(amount),
  rounded: m.roundMoney(amount),
  millions: m.shortMoney(amount * 1e4),
  axis: m.axisMoney(amount),
  growing: m.splitAmount(amount, 4),
  menu: await m.listCurrencies(),
}));
