export const DRAFTS_DB_NAME = "tsa-compliance-drafts";
export const DRAFTS_DB_VERSION = 1;
export const DRAFT_STORE_NAME = "drafts";
export const KEY_STORE_NAME = "keys";
export const KEY_ID = "studio-draft-key";

export interface StoredKey {
  id: string;
  key: CryptoKey;
}

export const DEFAULT_STORAGE_ERROR =
  "Saved changes could not be stored in this browser. Your entries are still on this page.";

export function openDraftDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("This browser does not support local draft storage."));
      return;
    }
    const request = indexedDB.open(DRAFTS_DB_NAME, DRAFTS_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DRAFT_STORE_NAME)) {
        db.createObjectStore(DRAFT_STORE_NAME, { keyPath: "evidenceId" });
      }
      if (!db.objectStoreNames.contains(KEY_STORE_NAME)) {
        db.createObjectStore(KEY_STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("The browser blocked local draft storage."));
  });
}

export function writeStore(
  db: IDBDatabase,
  storeName: string,
  action: (store: IDBObjectStore) => IDBRequest,
  errorMessage = DEFAULT_STORAGE_ERROR,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(storeName, "readwrite");
    } catch (error) {
      reject(error);
      return;
    }
    let request: IDBRequest | undefined;
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(request?.error ?? tx.error ?? new Error(errorMessage));
    tx.onabort = () => reject(request?.error ?? tx.error ?? new Error(errorMessage));
    try {
      request = action(tx.objectStore(storeName));
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // The transaction may already be closed.
      }
      reject(error);
    }
  });
}

export function readStore<T>(
  db: IDBDatabase,
  storeName: string,
  key: IDBValidKey,
  errorMessage = "The browser blocked local draft storage.",
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(storeName, "readonly");
    } catch (error) {
      reject(error);
      return;
    }
    let result: T | undefined;
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error ?? new Error(errorMessage));
    tx.onabort = () => reject(tx.error ?? new Error(errorMessage));
    const request = tx.objectStore(storeName).get(key);
    request.onsuccess = () => {
      result = request.result as T | undefined;
    };
  });
}

export function requireSubtleCrypto(message: string): SubtleCrypto {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new Error(message);
  }
  return crypto.subtle;
}

export async function getOrCreateKey(
  db: IDBDatabase,
  subtle: SubtleCrypto,
  errorMessage = DEFAULT_STORAGE_ERROR,
): Promise<CryptoKey> {
  const stored = await readStore<StoredKey>(db, KEY_STORE_NAME, KEY_ID, errorMessage);
  if (stored?.key) return stored.key;

  // Create a candidate key, then check again inside one readwrite transaction.
  // IndexedDB serialises readwrite transactions across tabs, so all callers
  // agree on one stored key even when the first saves happen together.
  const candidate = await subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  return await new Promise<CryptoKey>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(KEY_STORE_NAME, "readwrite");
    } catch (error) {
      reject(error);
      return;
    }
    let chosen = candidate;
    tx.oncomplete = () => resolve(chosen);
    tx.onerror = () => reject(tx.error ?? new Error(errorMessage));
    tx.onabort = () => reject(tx.error ?? new Error(errorMessage));
    try {
      const store = tx.objectStore(KEY_STORE_NAME);
      const request = store.get(KEY_ID);
      request.onsuccess = () => {
        const existing = request.result as StoredKey | undefined;
        if (existing?.key) {
          chosen = existing.key;
          return;
        }
        try {
          store.put({ id: KEY_ID, key: candidate } satisfies StoredKey);
        } catch (error) {
          try {
            tx.abort();
          } catch {
            // The transaction may already be closed.
          }
          reject(error);
        }
      };
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // The transaction may already be closed.
      }
      reject(error);
    }
  });
}

export async function encryptBytes(
  data: BufferSource,
  key: CryptoKey,
  subtle: SubtleCrypto,
): Promise<{ iv: Uint8Array; ciphertext: ArrayBuffer }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv }, key, data);
  return { iv, ciphertext };
}

export async function decryptBytes(
  iv: Uint8Array | ArrayBuffer,
  ciphertext: ArrayBuffer,
  key: CryptoKey,
  subtle: SubtleCrypto,
): Promise<ArrayBuffer> {
  return await subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(iv) },
    key,
    ciphertext,
  );
}
