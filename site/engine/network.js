// Asking the public servers of the blockchains: we slow down and try again when one of them holds us back.

const ATTEMPTS = 4; // for a failure
const THROTTLED_ATTEMPTS = 10; // for a 429 error: waiting is enough
const resumeTimes = new Map(); // server -> time from which we can call it again

/** The remote service gave no usable answer. */
export class NetworkError extends Error {}
/** The service answers, but does not know what we are asking for (404). */
export class NotFound extends NetworkError {}

export const wait = (seconds) => new Promise((resolve) => { setTimeout(resolve, seconds * 1000); });

/** Returns the JSON answer. With a `body`, the request goes out as a POST. */
export async function call(url, { body, attempts = ATTEMPTS } = {}) {
  const name = new URL(url).hostname;
  const request = body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const maxThrottled = attempts < ATTEMPTS ? 2 : THROTTLED_ATTEMPTS; // if there is another server to try, we insist less
  let failures = 0, throttled = 0, reason = "";
  while (failures < attempts && throttled < maxThrottled) {
    // If another reading has just been throttled, we wait too
    const pause = (resumeTimes.get(name) ?? 0) - Date.now();
    if (pause > 0) await wait(pause / 1000);
    let response = null;
    try {
      response = await fetch(url, { ...request, signal: AbortSignal.timeout(60_000) });
    } catch (error) {
      reason = error.name;
    }
    if (response?.status === 404) throw new NotFound(`${name} can’t find this address`);
    if (response?.status === 429) {
      throttled += 1;
      reason = "too many requests, try again in a few minutes";
      const advice = Number(response.headers.get("Retry-After"));
      resumeTimes.set(name, Date.now() + 1000 * (advice > 0 ? Math.min(advice, 60) : 10));
      continue;
    }
    if (response?.ok) {
      try {
        return await response.json();
      } catch {
        reason = "unreadable answer";
      }
    } else if (response) {
      reason = `error ${response.status}`;
      if (response.status < 500) break; // a refused request will be refused again next time
    }
    failures += 1;
    if (failures < attempts) await wait(2 ** failures);
  }
  throw new NetworkError(`${name} isn’t responding properly (${reason})`);
}

/** Asks several questions in a single request. Returns {result} or {error} for each one, in order. */
export async function askAll(url, requests, options) {
  const batch = requests.map(([method, params], id) => ({ jsonrpc: "2.0", id, method, params }));
  const responses = [await call(url, { ...options, body: batch })].flat(); // a single question sometimes comes back without its list
  const byId = new Map(responses.map((r) => [r.id, r]));
  return batch.map(({ id }) => byId.get(id) ?? responses.find((r) => r.id == null) ?? {});
}
