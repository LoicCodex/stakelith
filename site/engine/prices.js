// The prices of the currencies in euros.
import { call } from "./network.js";

const PRICES_URL = "https://api.coingecko.com/api/v3/simple/price";
const IDS = { SOL: "solana", GRAM: "the-open-network", ETH: "ethereum", BTC: "bitcoin",
  TRX: "tron", HYPE: "hyperliquid", USD: "usd-coin" }; // USDC is worth one dollar

export async function euroPrices() {
  const data = await call(`${PRICES_URL}?ids=${Object.values(IDS)}&vs_currencies=eur`);
  return Object.fromEntries(Object.entries(IDS).map(([currency, name]) => [currency, data[name].eur]));
}
