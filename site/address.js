// Recognizing an address, refusing a secret, and tracking a wallet.
import { ask } from "./data.js";
import { t } from "./language.js";

const FORMATS = [
  ["auto", /^0x[0-9a-f]{40}$/i], // it works on several networks: we look everywhere
  ["bitcoin", /^bc1[a-z0-9]{39,59}$/],
  ["ton", /^([\w-]{48}|-?[01]:[0-9a-f]{64})$/i],
  ["tron", /^T[1-9A-HJ-NP-Za-km-z]{33}$/],
  ["solana", /^[1-9A-HJ-NP-Za-km-z]{32,44}$/],
];
/** The network of an address, from its shape. */
export const networkOf = (address) => FORMATS.find(([, format]) => format.test(address))?.[0];

/** 12 simple words in a row, or a very long key: that looks too much like a secret. */
const SECRET = /(?:\b[a-z]{3,8}\b[\s,]+){11}\b[a-z]{3,8}\b|\b(?:0x)?[0-9a-fA-F]{64}\b|\b[1-9A-HJ-NP-Za-km-z]{80,90}\b/;
export const isSecret = (text) => SECRET.test(text);

export const saveWallet = (wallet) => ask("wallets", "POST", wallet);

/** The “paste your address” field, on the home page and on a tracker that is still empty. */
export function connectStartForm(form, onAdded) {
  const field = form.elements.address;
  const warning = form.querySelector(".warning");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const address = field.value.trim();
    const network = networkOf(address);
    if (!network) {
      const secret = isSecret(address);
      if (secret) field.value = "";
      warning.textContent = secret
        ? t`This looks like a recovery phrase or a private key, so we erased it. Never paste it on a website.`
        : t`This address doesn’t match any supported network. Check that you copied all of it.`;
      return;
    }
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      await saveWallet({ network, address, name: "" });
      field.value = warning.textContent = "";
      onAdded();
    } catch (error) {
      // 409: the address is already tracked
      if (error.status === 409) onAdded();
      else warning.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}
