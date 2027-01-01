// Shared by the standalone callback document and the password recovery page.
// Never persist the URL, authorization code, verifier or session.
const ledger = "refillspot:auth-claims:v1";
const lifetime = 10 * 60_000;
const maxEntries = 128;

function active(entries) {
  if (!Array.isArray(entries)) {
    throw new Error("Invalid claim history");
  }
  return entries.filter((entry) => entry.until > Date.now());
}

function claimIndexedDB(factory, item) {
  return new Promise((resolve, reject) => {
    let done = false;
    let transaction;
    const open = factory.open("refillspot-callbacks", 1);
    const fail = () => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      reject(new Error("Claim storage unavailable"));
    };
    const timer = setTimeout(() => {
      fail();
      try {
        transaction?.abort();
      } catch {
        // A transaction may already be committing. Never start another exchange.
      }
    }, 1200);
    open.onerror = open.onblocked = fail;
    open.onupgradeneeded = () => {
      if (done) {
        open.transaction?.abort();
        return;
      }
      open.result.createObjectStore("claims");
    };
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (done) {
          return;
        }
        transaction = db.transaction("claims", "readwrite");
        const store = transaction.objectStore("claims");
        let claimed = false;
        const read = store.get("recent");
        read.onsuccess = () => {
          if (done) {
            return;
          }
          try {
            const recent = active(read.result ?? []);
            if (recent.some((entry) => entry.key === item.key)) {
              return;
            }
            if (recent.length >= maxEntries) {
              transaction.abort();
              return;
            }
            store.put([...recent, item], "recent");
            claimed = true;
          } catch {
            fail();
          }
        };
        transaction.oncomplete = () => {
          clearTimeout(timer);
          done = true;
          resolve(claimed);
        };
        transaction.onabort = fail;
      } catch {
        fail();
      } finally {
        db.close();
      }
    };
  });
}

// With a Web Lock, mirror every winning claim so an IndexedDB outage in
// another tab cannot open a second path. localStorage alone is not atomic.
async function claimUnderLock(platform, item) {
  let recent;
  try {
    recent = active(JSON.parse(platform.localStorage.getItem(ledger) ?? "[]"));
  } catch {
    // IndexedDB may still work if localStorage is unavailable.
  }
  if (recent?.some((entry) => entry.key === item.key)) {
    return false;
  }
  let recorded = false;
  try {
    const claimed = await claimIndexedDB(platform.indexedDB, item);
    if (!claimed) {
      return false;
    }
    recorded = true;
  } catch {
    // Only the holder of the shared lock can use the fallback below.
  }
  if (recent && recent.length < maxEntries) {
    try {
      platform.localStorage.setItem(ledger, JSON.stringify([...recent, item]));
      return true;
    } catch {
      // A quota error is safe only if IndexedDB already committed.
    }
  }
  if (!recorded) {
    throw new Error("Claim storage unavailable");
  }
  return true;
}

export async function claimCallback(code, platform = globalThis) {
  const digest = await platform.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(code),
  );
  const key = Array.from(new Uint8Array(digest), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  const item = { key, until: Date.now() + lifetime };
  const locks = platform.navigator?.locks;
  if (!locks?.request) {
    return claimIndexedDB(platform.indexedDB, item);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    return await locks.request(ledger, { signal: controller.signal }, () => {
      clearTimeout(timer);
      return claimUnderLock(platform, item);
    });
  } finally {
    clearTimeout(timer);
  }
}
