// Native staking on the Solana blockchain.
//
// The official server refuses requests from websites. This one accepts them, but a different computer
// answers each time: they don't all have the answer, and none keeps more than ten epochs of rewards. So we
// insist, and the history gets longer with each visit.
import { NetworkError, call } from "./network.js";

const SERVER = "https://solana.api.pocket.network";
const STAKE_PROGRAM = "Stake11111111111111111111111111111111111111";
const LAMPORTS = 1e9; // 1 SOL = 1 billion lamports
const SECONDS_PER_YEAR = 365.25 * 24 * 3600;
export const KEPT_EPOCHS = 10;
const ADDRESSES_PER_REQUEST = 32; // the server refuses to read more at once

// A stake account is a sequence of bytes. From the 44th one, it holds the address of the owner.
const OWNER_BYTE = 44;

export const toSol = (lamports) => lamports / LAMPORTS;

/** A single attempt. A response that is not `isValid` counts as an error. */
async function attempt(method, params, isValid) {
  const { result, error } = await call(SERVER, { attempts: 1, body: { jsonrpc: "2.0", id: 1, method, params } });
  if (result === undefined || !isValid(result)) throw new NetworkError(`Solana refuses ${method}: ${error?.message}`);
  return result;
}

/** Asks the question until it reaches a computer that can answer, `atOnce` at a time. */
async function ask(method, params, { attempts = 9, atOnce = 1, isValid = () => true } = {}) {
  let failure;
  for (let done = 0; done < attempts; done += atOnce) {
    try {
      return await Promise.any(Array.from({ length: atOnce }, () => attempt(method, params, isValid)));
    } catch (errors) {
      [failure] = errors.errors;
    }
  }
  throw failure;
}

/** Keeps what is useful in a stake account, or null if it is not delegated. */
function readAccount(address, account) {
  const delegation = account.data.parsed?.info.stake?.delegation;
  return delegation ? {
    address,
    validator: delegation.voter,
    stake: toSol(Number(delegation.stake)),
    startEpoch: Number(delegation.activationEpoch),
    endEpoch: Number(delegation.deactivationEpoch), // huge if it has not been withdrawn
  } : null;
}

/** Delegated accounts of a wallet, or the stake account itself. */
export async function stakeAccounts(address) {
  const filter = { memcmp: { offset: OWNER_BYTE, bytes: address } };
  // Few computers accept this search: we ask three at a time
  const response = await ask("getProgramAccounts", [STAKE_PROGRAM, { encoding: "jsonParsed", filters: [filter] }],
    { attempts: 18, atOnce: 3 });
  let found = response.map((a) => readAccount(a.pubkey, a.account));
  if (!found.length) {
    const { value: account } = await ask("getAccountInfo", [address, { encoding: "jsonParsed" }]);
    if (account?.owner === STAKE_PROGRAM) found = [readAccount(address, account)];
  }
  return found.filter(Boolean);
}

/** Map(account -> {date, amount, balance}) for one epoch. The ones whose reward was not found are missing. */
export async function rewards(epoch, accounts) {
  const result = new Map();
  for (let i = 0; i < accounts.length; i += ADDRESSES_PER_REQUEST) {
    const batch = accounts.slice(i, i + ADDRESSES_PER_REQUEST);
    const response = await ask("getInflationReward", [batch, { epoch }], { isValid: (r) => r.some(Boolean) }).catch(() => []);
    for (const [n, r] of response.entries()) {
      if (r) result.set(batch[n], { slot: r.effectiveSlot, amount: toSol(r.amount), balance: toSol(r.postBalance) });
    }
  }
  if (!result.size) return result;
  // Everyone is paid at the same time, give or take a few minutes
  const [{ slot }] = result.values();
  const date = await ask("getBlockTime", [slot], { attempts: 4, isValid: Number.isInteger }).catch(() => null);
  for (const r of result.values()) r.date = date;
  return result;
}

/** Progress of the current epoch, speed of the network and inflation. */
export async function networkState() {
  const [info, measures, inflation] = await Promise.all([
    ask("getEpochInfo", []), ask("getRecentPerformanceSamples", [60]), ask("getInflationRate", []),
  ]);
  const total = (key) => measures.reduce((sum, m) => sum + m[key], 0);
  const duration = info.slotsInEpoch * total("samplePeriodSecs") / total("numSlots");
  const progress = info.slotIndex / info.slotsInEpoch;
  const start = Date.now() / 1000 - progress * duration;
  return {
    epoch: info.epoch, progress, duration, start, end: start + duration,
    epochs_per_year: SECONDS_PER_YEAR / duration, inflation: inflation.total,
  };
}
