// Runs the engine of the published site outside a browser:
// node engine.mjs PORT '[{"network": ..., "address": ...}]'
// All its requests go to the fake Internet of test_engine.py. It prints what “My staking” would show.
const [, , port, wallets] = process.argv;
const wait = globalThis.setTimeout;
globalThis.setTimeout = (action, delay) => wait(action, Math.min(delay, 5));
const internet = globalThis.fetch;
globalThis.fetch = (url, options) => internet(`http://127.0.0.1:${port}/?${encodeURIComponent(url)}`, options);

const { respond } = await import("../site/engine/api.js");
const added = [];
for (const w of JSON.parse(wallets)) added.push(await respond("POST", "wallets", { name: "", ...w }));
let state;
do {
  await new Promise((resolve) => { wait(resolve, 20); });
  state = await respond("GET", "state");
} while (state.running);
console.log(JSON.stringify({ added, state }));
process.exit(0);
