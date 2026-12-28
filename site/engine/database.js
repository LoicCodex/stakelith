// The memory of the tracker: a small database kept in the browser (IndexedDB). Nothing leaves it.
//
// One drawer per key: “wallet 3” keeps an address and all its history, “rate rETH” the value of that token
// day by day, and “prices” or “solana” the latest information read.

const memory = new Map(); // if the browser refuses to keep anything, we remember it for the length of the visit

const database = new Promise((resolve) => {
  try {
    const request = indexedDB.open("stakelith", 2);
    request.onupgradeneeded = ({ oldVersion }) => {
      const drawers = request.result.createObjectStore("drawers");
      if (oldVersion) moveFromVersion1(request.transaction.objectStore("tiroirs"), drawers);
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close(); // a newer version, opened in another tab, can go ahead
      resolve(request.result);
    };
    request.onerror = () => resolve(null);
  } catch {
    resolve(null);
  }
});

// Version 1 stored the same data under French names
const NEW_NAMES = { portefeuille: "wallet", taux: "rate", ordre: "order", prochain: "next", reseau: "network", adresse: "address",
  nom: "name", depot: "deposit", lu: "synced", comptes: "accounts", recompenses: "rewards", soldes: "balances", validateur: "validator",
  epochDebut: "startEpoch", epochFin: "endEpoch", compte: "account", montant: "amount", solde: "balance", aReclamer: "claimable" };

/** Keeps the addresses, their history and their order. The next sync reads the rest again. */
function moveFromVersion1(former, drawers) {
  former.openCursor().onsuccess = ({ target }) => {
    const cursor = target.result;
    if (!cursor) return former.transaction.db.deleteObjectStore("tiroirs");
    const [word, ...rest] = cursor.key.split(" "); // “taux rETH” becomes “rate rETH”
    if (NEW_NAMES[word]) drawers.put(rename(cursor.value), [NEW_NAMES[word], ...rest].join(" "));
    cursor.continue();
  };
}

/** The same data, under its new names. */
function rename(value) {
  if (Array.isArray(value)) return value.map(rename);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [NEW_NAMES[key] ?? key, rename(v)]));
}

/** Opens the drawers for the length of an action. It is saved in full, or not at all. */
async function withStore(mode, action) {
  const opened = await database;
  return new Promise((resolve, reject) => {
    const transaction = opened.transaction("drawers", mode);
    let result;
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = transaction.onerror = () => reject(transaction.error);
    action(transaction.objectStore("drawers"), (value) => { result = value; });
  });
}

export async function read(key, fallback = null) {
  if (!await database) return structuredClone(memory.get(key)) ?? fallback;
  return withStore("readonly", (drawers, setResult) => {
    const request = drawers.get(key);
    request.onsuccess = () => setResult(request.result ?? fallback);
  });
}

/** Everything whose key starts with this word: readAll("wallet") gives every wallet. */
export async function readAll(start) {
  if (!await database) return [...memory].filter(([key]) => key.startsWith(`${start} `)).map(([, v]) => structuredClone(v));
  return withStore("readonly", (drawers, setResult) => {
    const request = drawers.getAll(IDBKeyRange.bound(`${start} `, `${start} \uffff`));
    request.onsuccess = () => setResult(request.result);
  });
}

export async function save(key, value) {
  if (!await database) return void memory.set(key, structuredClone(value));
  return withStore("readwrite", (drawers) => { drawers.put(value, key); });
}

/**
 * Reads a drawer, changes it and puts it back without anyone slipping in between, not even another tab.
 * If it has disappeared in the meantime, it does not come back: a wallet removed while being read stays removed.
 */
export async function update(key, change) {
  if (!await database) {
    if (memory.has(key)) memory.set(key, change(memory.get(key)));
    return;
  }
  return withStore("readwrite", (drawers) => {
    const request = drawers.get(key);
    request.onsuccess = () => { if (request.result) drawers.put(change(request.result), key); };
  });
}

export async function erase(key) {
  if (!await database) return void memory.delete(key);
  return withStore("readwrite", (drawers) => { drawers.delete(key); });
}
