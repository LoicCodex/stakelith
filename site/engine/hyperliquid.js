// HYPE staking on Hyperliquid. Rewards land every day, and restake themselves.
import { call } from "./network.js";

const read = (type, params) => call("https://api.hyperliquid.xyz/info", { body: { type, ...params } });

/** {validator: HYPE entrusted}. */
export async function delegations(address) {
  return Object.fromEntries((await read("delegations", { user: address }) ?? []).map((d) => [d.validator, Number(d.amount)]));
}

/**
 * One [date, amount, HYPE staked just before] per reward, from the oldest to the most recent.
 *
 * We know today's stake, the rewards and the past deposits. Going back in time, we take each of them out
 * and find the stake of each day.
 */
export async function rewards(address, stake) {
  const events = (await read("delegatorRewards", { user: address }) ?? [])
    .map((r) => ({ date: r.time, amount: Number(r.totalAmount), gain: r.source === "delegation" }));
  for (const { time, delta } of await read("delegatorHistory", { user: address }) ?? []) {
    if (delta.delegate) events.push({ date: time, amount: Number(delta.delegate.amount) * (delta.delegate.isUndelegate ? -1 : 1) });
  }
  const result = [];
  for (const { date, amount, gain } of events.sort((a, b) => b.date - a.date)) {
    stake -= amount;
    if (gain) result.unshift([Math.floor(date / 1000), amount, Math.max(stake, 0)]);
  }
  return result;
}

/** {address: {name, commission, apy}} of each validator. */
export async function validators() {
  return Object.fromEntries((await read("validatorSummaries")).map((v) => [v.validator, {
    name: v.name.trim().slice(0, 40), commission: Number(v.commission),
    apy: v.isActive ? Number(Object.fromEntries(v.stats).month.predictedApr) : 0,
  }]));
}
