// Liquid staking on TON, read with TonAPI.
import { NotFound, call } from "./network.js";

const SERVER = "https://tonapi.io/v2";
const POOL = "EQCkWxfyhAkim3g2DjKQQg8T5P4g-Q1-K_jErGcDJZ4i-vqR"; // Tonstakers
const TOKENS = {
  tsTON: "EQC98_qAmNEptUtPc7W6xdHh_ZHrBUFpw5Ft_IzNU20QAJav", // Tonstakers
  stGRAM: "EQDNhy-nxYFgUqzfUzImBEP67JqsyMIcyk2S5_RwNNEYku0k", // bemo
  hGRAM: "EQDPdq8xjAhytYqfGSX8KcFWIReCufsB9Wdg0pLlYSO_h76w", // Hipo
};
const DAY = 86400;

const read = (path) => call(SERVER + path);

/** {token: quantity} for each known liquid staking token. */
export async function balances(address) {
  const result = {};
  for (const [token, contract] of Object.entries(TOKENS)) {
    try {
      result[token] = Number((await read(`/accounts/${address}/jettons/${contract}`)).balance) / 1e9;
    } catch (error) {
      if (!(error instanceof NotFound)) throw error;
      result[token] = 0; // this address has never had this token
    }
  }
  return result;
}

/** Value of a token, in GRAM. */
export async function currentRate(token) {
  const data = await read(`/rates?tokens=${TOKENS[token]}&currencies=ton`);
  return Object.values(data.rates)[0].prices.TON;
}

/** [date, rate] pairs over a year, from the oldest to the most recent: one point per day over 90 days. */
export async function rateHistory(token) {
  const end = Math.floor(Date.now() / 1000);
  const points = new Map();
  for (const [days, number] of [[365, 200], [90, 90]]) {
    const data = await read(`/rates/chart?token=${TOKENS[token]}&currency=ton`
      + `&start_date=${end - days * DAY}&end_date=${end}&points_count=${number}`);
    for (const [date, rate] of data.points) points.set(Math.trunc(date), rate);
  }
  return [...points].sort((a, b) => a[0] - b[0]);
}

/** Annual yield advertised by Tonstakers (0.12 for 12%). */
export const poolApy = async () => (await read(`/staking/pool/${POOL}`)).pool.apy / 100;
