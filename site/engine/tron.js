// TRX staking, read with TronGrid: you lock your TRX, you vote for a representative, then you claim your rewards.
import { call, wait } from "./network.js";

const SERVER = "https://api.trongrid.io";
const SUN = 1e6; // 1 TRX = 1 million sun
const YEAR = 365.25 * 24 * 3600;
const BLOCKS_PER_YEAR = YEAR / 3;
const ELECTED = 27, REWARDED = 127; // those who produce the blocks, and those who are paid for their votes
const PAGES = 5; // of 200 transactions, to find the rewards already claimed
const PAUSE = 1.1; // in seconds: without a key, TronGrid blocks us if we read two pages within the same second

const read = (method, params) => call(`${SERVER}/wallet/${method}`, { body: { ...params, visible: true } });
const sum = (numbers) => numbers.reduce((total, n) => total + n, 0);

/** TRX locked, votes cast and rewards not claimed yet. */
export async function account(address) {
  const data = await read("getaccount", { address });
  // The energy lent to someone else comes from TRX that stay locked, and still vote
  const frozen = sum((data.frozenV2 ?? []).map((b) => b.amount ?? 0)) + (data.delegated_frozenV2_balance_for_bandwidth ?? 0)
    + (data.account_resource?.delegated_frozenV2_balance_for_energy ?? 0);
  const votes = Object.fromEntries((data.votes ?? []).map((v) => [v.vote_address, v.vote_count]));
  const { reward = 0 } = await read("getReward", { address });
  return { stake: Math.max(frozen / SUN, sum(Object.values(votes))), votes, claimable: reward / SUN };
}

/** [date, amount] pairs of the rewards already claimed. */
export async function withdrawals(address, since) {
  const result = [];
  let cursor = "";
  for (let n = 0; n < PAGES; n += 1) {
    await wait(PAUSE);
    const page = await call(`${SERVER}/v1/accounts/${address}/transactions`
      + `?limit=200&only_from=true&only_confirmed=true&min_timestamp=${Math.floor(since * 1000)}${cursor}`);
    for (const t of page.data) if (t.withdraw_amount) result.push([Math.floor(t.block_timestamp / 1000), t.withdraw_amount / SUN]);
    if (!page.meta.fingerprint) break;
    cursor = `&fingerprint=${page.meta.fingerprint}`;
  }
  return result.sort((a, b) => a[0] - b[0]);
}

/** {address: {name, commission, apy}} for these candidates. */
export async function representatives(addresses) {
  const rules = Object.fromEntries((await read("getchainparameters")).chainParameter.map((r) => [r.key, r.value ?? 0]));
  await wait(PAUSE); // this list counts as a page: right after another one, it is refused
  const { witnesses } = await call(`${SERVER}/wallet/listwitnesses?visible=true`);
  const candidates = witnesses.sort((a, b) => (b.voteCount ?? 0) - (a.voteCount ?? 0));
  const allVotes = sum(candidates.slice(0, REWARDED).map((c) => c.voteCount ?? 0));
  const result = {};
  for (const [rank, { address, voteCount: votes, url }] of candidates.entries()) {
    if (!votes || !addresses.includes(address)) continue;
    const commission = (await read("getBrokerage", { address })).brokerage / 100;
    let perVote = rank < REWARDED ? rules.getWitness127PayPerBlock / allVotes : 0;
    if (rank < ELECTED) perVote += rules.getWitnessPayPerBlock / ELECTED / votes; // they produce one block out of 27
    result[address] = { name: (URL.canParse(url) && new URL(url).hostname) || url || null, commission, apy: (perVote / SUN) * BLOCKS_PER_YEAR * (1 - commission) };
  }
  return result;
}

export const oneYearAgo = () => Date.now() / 1000 - YEAR;
