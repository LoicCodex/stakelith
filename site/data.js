// Asking for data: from the Python program at home, from the browser itself on the published site.
import { t, tMessage } from "./language.js";

/** Published on the Internet, the site has no program behind it. */
export const online = document.documentElement.classList.contains("online");

/** Your settings, kept by the browser. Some browsers refuse: never mind. */
export const stored = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
export const store = (key, value) => { try { localStorage.setItem(key, value); } catch { /* it will be forgotten */ } };

const siteError = (message, status) => Object.assign(new Error(message), { status });

export async function fetchJson(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw siteError(t`The program has stopped. Run python main.py again in PowerShell, then retry.`, 0);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (typeof data?.detail === "string") throw siteError(tMessage(data.detail), response.status);
    throw siteError(response.status === 422
      ? t`Check the form fields.`
      : t`The program ran into an error. Look at what PowerShell shows.`, response.status);
  }
  return data;
}

/**
 * Your tracker: ask("state"), or ask("wallets", "POST", {...}).
 * At home, the Python program answers. On the published site, the engine/ folder does the same work in your browser.
 */
export async function ask(path, method = "GET", body) {
  if (!online) {
    return fetchJson(`api/${path}`, body ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { method });
  }
  const { respond } = await import("./engine/api.js");
  return respond(method, path, body).catch((error) => { throw siteError(tMessage(error.message), error.status); });
}

let pending = null;
/** The platforms, their yields and the exchange rates. The page and its menus ask together: a single request leaves. */
export function fetchPlatforms() {
  pending ??= readPlatforms().finally(() => { pending = null; });
  return pending;
}

/** Live if the program is running, otherwise the last ones published. */
async function readPlatforms() {
  const live = online ? null : await fetchJson("api/platforms").catch(() => null);
  const platforms = live ?? await fetchJson("platforms.json");
  for (const p of platforms.list) p.name = tMessage(p.name); // “Direct vote” is the only one that is not a brand
  return platforms;
}

/**
 * The ranking of Solana validators: from your own sync if the program is running, otherwise the last one published.
 */
export async function fetchValidators() {
  const yours = online ? null : await fetchJson("api/validators").catch(() => null);
  return yours?.list.length ? yours : fetchJson("validators.json");
}

/** The biggest platform for a crypto, measured if possible: the reference while we don't know yours yet. */
export function reference(platforms, network) {
  const list = platforms.list.filter((p) => p.network === network).sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
  const p = list.find((x) => x.apy != null) ?? list.find((x) => x.advertised != null);
  return p && { ...p, apy: p.apy ?? p.advertised, measured: p.apy != null };
}
