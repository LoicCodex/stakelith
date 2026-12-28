// BTC staking with Babylon: the BTC stay on Bitcoin, simply locked.
import { NotFound, call } from "./network.js";

const SERVER = "https://staking-api.babylonlabs.io";
const SATOSHIS = 1e8; // 1 BTC = 100 million satoshis
export const TOKEN = "BTC"; // no token is created: these are the real BTC

const read = async (path) => (await call(SERVER + path)).data;

/** BTC currently staked by a Bitcoin address. */
export async function stake(address) {
  let keys;
  try {
    keys = await read(`/v1/staker/pubkey-lookup?address=${address}`);
  } catch (error) {
    if (error instanceof NotFound) return 0;
    throw error;
  }
  if (!keys[address]) return 0; // this address has never used Babylon
  return (await read(`/v2/staker/stats?staker_pk_hex=${keys[address]}`)).active_tvl / SATOSHIS;
}
