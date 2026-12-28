// The tokens that earn something on Ethereum: in ETH, in BTC and in dollars. A contract says how much each
// one is worth.
import TOKENS from "./tokens.json" with { type: "json" }; // the Python program reads the same list
import { NetworkError, askAll } from "./network.js";

// The first one answers without counting, but only knows the present. The second one keeps the whole past
// of the blockchain, and accepts 60 questions per minute.
const PRESENT = "https://ethereum-rpc.publicnode.com";
const ARCHIVE = "https://eth.api.pocket.network";
const QUESTIONS_PER_BATCH = 30;
const BLOCKS_PER_DAY = 86400 / 12;

// A contract function is called by the first 4 bytes of the hash of its name
const BALANCE_OF = "0x70a08231"; // balanceOf(address)
const word = (n) => n.toString(16).padStart(64, "0");

// Multicall is a public contract: we hand it a list of questions, it asks them all and returns the answers
// together. Ten tokens therefore cost the server only one question.
const MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11";
const AGGREGATE = "0x82ad56cb"; // aggregate3((address,bool,bytes)[])
const DATE = [MULTICALL, "0x0f28c97d"]; // getCurrentBlockTimestamp()

export { TOKENS };

/** Which contract to ask, and with which function, to know how much a token is worth. */
function rateQuestion(token) {
  const { contract, rate } = TOKENS[token];
  return [rate.contract ?? contract, rate.selector + (rate.argument?.padStart(64, "0") ?? "")];
}

/** {token: quantity} for each known token that represents ETH, BTC or dollars. */
export async function balances(address, networks) {
  const tokens = Object.entries(TOKENS).filter(([, token]) => networks.includes(token.network));
  const owner = address.toLowerCase().replace("0x", "").padStart(64, "0");
  const numbers = await readNow(tokens.map(([, token]) => [token.contract, (token.shares ?? BALANCE_OF) + owner]));
  return Object.fromEntries(tokens.map(([name, token], i) => [name, Number(numbers[i]) / 10 ** (token.decimals ?? 18)]));
}

/** {token: [date, rate]}: what a token is worth, in ETH, in BTC or in dollars. */
export async function currentRates(tokens) {
  const [date, ...numbers] = await readNow([DATE, ...tokens.map(rateQuestion)]);
  return Object.fromEntries(tokens.map((token, i) => [token, [Number(date), toRate(token, numbers[i])]]));
}

/** {token: [[date, rate], ...]} for each requested number of days back. */
export async function rateHistory(tokens, days) {
  const [last] = await send([["eth_blockNumber", []]], [PRESENT, ARCHIVE]);
  const blocks = [...days].sort((a, b) => b - a).map((n) => `0x${(Number(last) - n * BLOCKS_PER_DAY).toString(16)}`);
  const result = Object.fromEntries(tokens.map((token) => [token, []]));
  for (const response of await read([DATE, ...tokens.map(rateQuestion)], blocks, [ARCHIVE])) {
    if (!response) continue;
    const [date, ...numbers] = response;
    tokens.forEach((token, i) => {
      if (numbers[i]) result[token].push([Number(date), toRate(token, numbers[i])]); // otherwise, the contract did not exist yet
    });
  }
  return result;
}

const toRate = (token, number) => Number(number) / 10 ** (TOKENS[token].rate.decimals ?? 18);

// --- Talking to the server ----------------------------------------------------------

async function readNow(questions) {
  const [numbers] = await read(questions, ["latest"], [PRESENT, ARCHIVE]);
  if (!numbers || numbers.includes(null)) throw new NetworkError("Ethereum didn’t answer every question");
  return numbers;
}

/** Asks the same questions at several moments of the past: one list of numbers per block. */
async function read(questions, blocks, servers) {
  const request = { to: MULTICALL, data: pack(questions) };
  const responses = [];
  for (let i = 0; i < blocks.length; i += QUESTIONS_PER_BATCH) {
    const batch = blocks.slice(i, i + QUESTIONS_PER_BATCH);
    responses.push(...await send(batch.map((block) => ["eth_call", [request, block]]), servers));
  }
  return responses.map((r) => (r ? unpack(r) : null));
}

/** Sends [[method, parameters], ...] to the first server that answers. */
async function send(requests, servers) {
  for (const server of servers) {
    const last = server === servers.at(-1);
    try {
      const responses = await askAll(server, requests, last ? {} : { attempts: 2 });
      if (responses.some((r) => r.result)) return responses.map((r) => r.result);
    } catch (error) {
      if (last) throw error;
    }
  }
  throw new NetworkError("Ethereum refuses the request");
}

// A contract reads and answers in words of 32 bytes, which is 64 hexadecimal digits. Data of variable
// length is stored further away, and a word tells at what distance.

/** Writes [[contract, data], ...] the way Multicall expects them. */
function pack(questions) {
  const records = questions.map(([contract, data]) => {
    const bytes = data.slice(2);
    // contract, “carry on even if this question fails”, distance of the data, their length
    return contract.slice(2).toLowerCase().padStart(64, "0") + word(1) + word(96) + word(bytes.length / 2)
      + bytes.padEnd(Math.ceil(bytes.length / 64) * 64, "0");
  });
  let place = 32 * records.length;
  const offsets = records.map((record) => {
    const here = word(place);
    place += record.length / 2;
    return here;
  });
  return AGGREGATE + word(32) + word(records.length) + offsets.join("") + records.join("");
}

/** Reads the answer of Multicall: one number per question, or null for those that failed. */
function unpack(text) {
  const words = text.slice(2).match(/.{64}/g).map((m) => BigInt(`0x${m}`));
  return words.slice(2, 2 + Number(words[1])).map((distance) => {
    const [success, , length, content] = words.slice(2 + Number(distance) / 32);
    return success && length >= 32n ? positive(content) : null;
  });
}

/** A debt is a negative number, whose first bit is 1. It counts as zero: it is not a deposit. */
const positive = (content) => (content >> 255n ? 0n : content);
