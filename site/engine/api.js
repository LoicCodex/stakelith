// On the published site, your browser does the work of the Python program itself: reading the blockchains,
// doing the maths, and keeping your addresses.
// The answers have the same shape as those of staking/api.py.
import * as database from "./database.js";
import { shorten, prepare, orderedWallets } from "./portfolio.js";
import { TOKENS, balances } from "./ethereum.js";
import { delegations } from "./hyperliquid.js";
import { NetworkError } from "./network.js";
import { ON_ETHEREUM, wallets, sync, drawerOf } from "./sync.js";

const NAMES = { solana: "Solana", ton: "TON", ethereum: "Ethereum", bitcoin: "Bitcoin", dollars: "Stablecoins", tron: "TRON",
  hyperliquid: "Hyperliquid" };
const MAX_AGE = 3600; // when the page opens, we sync if the last one is more than an hour old

const refuse = (message, status) => { throw Object.assign(new Error(message), { status }); };
const file = async (name) => (await fetch(name)).json();

/**
 * What the site measures every morning: the names of the validators, and prices to use until the current ones arrive.
 * They are in euros, like everywhere in this folder: money.js converts them into your currency.
 */
let published = null;
const fetchPublished = () => published ??= Promise.all([file("names.json"), file("platforms.json")])
  .then(([names, { prices }]) => ({ names, prices }))
  .catch(() => { published = null; return { names: {}, prices: {} }; });

let checkDue = true; // true when a page opens, and after each addition

async function state() {
  if (checkDue) {
    checkDue = false;
    if (await isStale()) sync();
  }
  return prepare(await fetchPublished());
}

async function isStale() {
  const [list, last] = [await wallets(), await database.read("sync")];
  return list.some((w) => !w.synced) || Boolean(list.length)
    && (!last || last.errors.length > 0 || Date.now() / 1000 - last.date > MAX_AGE);
}

/** The ranking published this morning, where your validators are marked. */
async function validators() {
  const ranking = await file("validators.json");
  const mine = new Set((await wallets()).flatMap((w) => w.accounts.map((a) => shorten(a.validator))));
  for (const v of ranking.list) v.mine = mine.has(v.id);
  return ranking;
}

async function add({ network, address, name, deposit, place }) {
  const list = await orderedWallets();
  const incoming = (network === "auto" ? await findNetworks(address) : [network])
    .filter((n) => !list.some((w) => w.network === n && w.address === address));
  if (!incoming.length) refuse("You’re already tracking this address.", 409);
  const added = [];
  for (const n of incoming) {
    const id = await database.read("next", 1);
    await database.save("next", id + 1);
    await database.save(drawerOf({ id }), { id, network: n, address, name: name.trim().slice(0, 40) || NAMES[n], deposit: deposit || null,
      synced: false, accounts: [], rewards: [], balances: {} });
    added.push(id);
  }
  if (place != null) await reorder(list.map((w) => w.id).toSpliced(place, 0, ...added));
  checkDue = true;
  navigator.storage?.persist?.().catch(() => {}); // asks the browser not to clean up your addresses
  return { added };
}

/** The networks where this 0x address holds something. If we find nothing, we track it on Ethereum. */
async function findNetworks(address) {
  const found = [];
  try {
    const owned = Object.entries(await balances(address, ON_ETHEREUM)).filter(([, balance]) => balance);
    found.push(...ON_ETHEREUM.filter((network) => owned.some(([token]) => TOKENS[token].network === network)));
    if (Object.keys(await delegations(address)).length) found.push("hyperliquid");
  } catch (error) {
    if (!(error instanceof NetworkError)) throw error;
  }
  return found.length ? found : ["ethereum"];
}

const reorder = (order) => database.save("order", order);

/** Returns the removed wallet and its place, so that the site can offer to put it back. */
async function remove(id) {
  const list = await orderedWallets();
  const place = list.findIndex((w) => w.id === id);
  if (place < 0) refuse("This wallet is no longer tracked.", 404);
  const { network, address, name, deposit } = list[place];
  await database.erase(drawerOf({ id }));
  return { network, address, name, deposit, place };
}

const ROUTES = {
  "GET state": state,
  "GET validators": validators,
  "POST wallets": add,
  "PUT wallets": reorder,
  "POST sync": async () => { sync(); }, // the site follows its progress with “state”
};

/** respond("GET", "state"), just as we would call GET /api/state on the Python program. */
export function respond(method, path, body) {
  const [name, id] = path.split("/");
  return id ? remove(Number(id)) : ROUTES[`${method} ${name}`](body);
}
