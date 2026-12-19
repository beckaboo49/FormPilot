import {
  KEY_ID,
  KEY_STORE_NAME,
  decryptBytes,
  encryptBytes,
  getOrCreateKey,
  openDraftDb,
  readStore,
  requireSubtleCrypto,
  type StoredKey,
} from "./encryption";
import type { StoredDocument } from "./types";

const DB_NAME = "tsa-compliance-documents";
const DB_VERSION = 2;
const STORE_NAME = "documents";
const PENDING_STORE_NAME = "pending";
const PDF_ENCRYPT_CRYPTO_ERROR =
  "This browser cannot encrypt PDF files here. Open the app over HTTPS and try again.";
const PDF_DECRYPT_CRYPTO_ERROR =
  "This browser cannot decrypt saved PDFs here. Open the app over HTTPS and try again.";
const PDF_STORAGE_ERROR =
  "The PDF could not be saved in this browser. Check that the browser allows local storage for this site.";
const PDF_DECRYPT_ERROR =
  "The saved PDF could not be decrypted. The stored file may be damaged or changed. It was not removed.";
const PDF_UNLOCK_ERROR =
  "The saved PDF could not be unlocked in this browser because its encryption key is missing.";
const PDF_VERIFY_ERROR =
  "The encrypted PDF copy could not be verified. The original PDF was kept.";

interface LegacyDocumentRecord {
  evidenceId: string;
  fileName: string;
  size: number;
  fingerprint: string;
  bytes: ArrayBuffer;
}

interface EncryptedDocumentRecord {
  evidenceId: string;
  fileName: string;
  size: number;
  fingerprint: string;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("This browser does not support local file storage."));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "evidenceId" });
      }
      if (!db.objectStoreNames.contains(PENDING_STORE_NAME)) {
        db.createObjectStore(PENDING_STORE_NAME, { keyPath: "evidenceId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("The browser blocked local file storage."));
  });
}

function runStoreRequest<T>(
  db: IDBDatabase,
  storeName: string,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let result: T;
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(storeName, mode);
    } catch (error) {
      reject(error);
      return;
    }
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("The browser storage request failed."));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("The browser storage request was cancelled."));
    let request: IDBRequest<T>;
    try {
      request = action(transaction.objectStore(storeName));
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // The transaction may already be closed.
      }
      reject(error);
      return;
    }
    request.onsuccess = () => {
      result = request.result;
    };
    transaction.oncomplete = () => resolve(result);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasDocumentMetadata(record: Record<string, unknown>): boolean {
  return (
    typeof record.evidenceId === "string" &&
    typeof record.fileName === "string" &&
    typeof record.size === "number" &&
    Number.isFinite(record.size) &&
    typeof record.fingerprint === "string"
  );
}

function isLegacyDocumentRecord(value: unknown): value is LegacyDocumentRecord {
  return (
    isRecord(value) &&
    hasDocumentMetadata(value) &&
    value.bytes instanceof ArrayBuffer
  );
}

function isEncryptedDocumentRecord(value: unknown): value is EncryptedDocumentRecord {
  if (!isRecord(value) || !hasDocumentMetadata(value)) return false;
  const iv = value.iv;
  const ivLength = iv instanceof Uint8Array || iv instanceof ArrayBuffer ? iv.byteLength : -1;
  return ivLength === 12 && value.ciphertext instanceof ArrayBuffer;
}

function toStoredDocument(record: LegacyDocumentRecord): StoredDocument {
  return {
    evidenceId: record.evidenceId,
    fileName: record.fileName,
    size: record.size,
    fingerprint: record.fingerprint,
    bytes: record.bytes,
  };
}

function sameMetadata(
  left: { evidenceId: string; fileName: string; size: number; fingerprint: string },
  right: { evidenceId: string; fileName: string; size: number; fingerprint: string },
): boolean {
  return (
    left.evidenceId === right.evidenceId &&
    left.fileName === right.fileName &&
    left.size === right.size &&
    left.fingerprint === right.fingerprint
  );
}

function bytesEqual(left: ArrayBuffer, right: ArrayBuffer): boolean {
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  if (a.byteLength !== b.byteLength) return false;
  for (let index = 0; index < a.byteLength; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function sameDocumentRecord(left: LegacyDocumentRecord, right: LegacyDocumentRecord): boolean {
  return sameMetadata(left, right) && bytesEqual(left.bytes, right.bytes);
}

async function getOrCreateDocumentKey(subtle: SubtleCrypto): Promise<CryptoKey> {
  const keyDb = await openDraftDb();
  try {
    return await getOrCreateKey(keyDb, subtle, PDF_STORAGE_ERROR);
  } finally {
    keyDb.close();
  }
}

async function getExistingDocumentKey(): Promise<CryptoKey> {
  const keyDb = await openDraftDb();
  try {
    const stored = await readStore<StoredKey>(
      keyDb,
      KEY_STORE_NAME,
      KEY_ID,
      "The saved PDF could not be unlocked in this browser.",
    );
    if (!stored?.key) throw new Error(PDF_UNLOCK_ERROR);
    return stored.key;
  } finally {
    keyDb.close();
  }
}

async function encryptDocumentRecord(
  record: Pick<LegacyDocumentRecord, "evidenceId" | "fileName" | "size" | "fingerprint" | "bytes">,
  subtle: SubtleCrypto,
  key: CryptoKey,
): Promise<EncryptedDocumentRecord> {
  const { iv, ciphertext } = await encryptBytes(record.bytes, key, subtle);
  return {
    evidenceId: record.evidenceId,
    fileName: record.fileName,
    size: record.size,
    fingerprint: record.fingerprint,
    iv,
    ciphertext,
  };
}

export async function getDocument(evidenceId: string): Promise<StoredDocument | undefined> {
  const db = await openDb();
  try {
    const raw = await runStoreRequest<unknown>(db, STORE_NAME, "readonly", (store) =>
      store.get(evidenceId),
    );
    if (raw === undefined) return undefined;
    if (isLegacyDocumentRecord(raw)) return toStoredDocument(raw);
    if (!isEncryptedDocumentRecord(raw)) {
      throw new Error(
        "The saved PDF record uses a damaged or unsupported format. The stored data was not changed.",
      );
    }
    const subtle = requireSubtleCrypto(PDF_DECRYPT_CRYPTO_ERROR);
    const key = await getExistingDocumentKey();
    let plain: ArrayBuffer;
    try {
      plain = await decryptBytes(raw.iv, raw.ciphertext, key, subtle);
    } catch {
      throw new Error(PDF_DECRYPT_ERROR);
    }
    return {
      evidenceId: raw.evidenceId,
      fileName: raw.fileName,
      size: raw.size,
      fingerprint: raw.fingerprint,
      bytes: plain,
    };
  } finally {
    db.close();
  }
}

export async function putDocument(record: StoredDocument): Promise<void> {
  const subtle = requireSubtleCrypto(PDF_ENCRYPT_CRYPTO_ERROR);
  const key = await getOrCreateDocumentKey(subtle);
  let encrypted: EncryptedDocumentRecord;
  try {
    encrypted = await encryptDocumentRecord(record, subtle, key);
  } catch {
    throw new Error("The PDF could not be encrypted. Nothing was saved.");
  }
  const db = await openDb();
  try {
    await runStoreRequest(db, STORE_NAME, "readwrite", (store) => store.put(encrypted));
  } finally {
    db.close();
  }
}

export async function deleteDocument(evidenceId: string): Promise<void> {
  await deleteDocuments([evidenceId]);
}

export async function deleteDocuments(evidenceIds: string[]): Promise<void> {
  if (evidenceIds.length === 0) return;
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction([STORE_NAME, PENDING_STORE_NAME], "readwrite");
      } catch (error) {
        reject(error);
        return;
      }
      transaction.onerror = () =>
        reject(transaction.error ?? new Error("The browser storage request failed."));
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("The browser storage request was cancelled."));
      transaction.oncomplete = () => resolve();
      try {
        const store = transaction.objectStore(STORE_NAME);
        const pending = transaction.objectStore(PENDING_STORE_NAME);
        for (const id of evidenceIds) {
          store.delete(id);
          pending.delete(id);
        }
      } catch (error) {
        try {
          transaction.abort();
        } catch {
          // The transaction may already be closed.
        }
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export async function listDocumentIds(): Promise<string[]> {
  const db = await openDb();
  try {
    const keys = await runStoreRequest<IDBValidKey[]>(db, STORE_NAME, "readonly", (store) =>
      store.getAllKeys(),
    );
    return keys.map((key) => String(key));
  } finally {
    db.close();
  }
}

function deletePendingQuietly(db: IDBDatabase, evidenceId: string): Promise<void> {
  return runStoreRequest(db, PENDING_STORE_NAME, "readwrite", (store) =>
    store.delete(evidenceId),
  ).catch(() => undefined);
}

async function verifyEncryptedReplacement(
  db: IDBDatabase,
  original: LegacyDocumentRecord,
  subtle: SubtleCrypto,
  key: CryptoKey,
): Promise<void> {
  const pending = await runStoreRequest<unknown>(db, PENDING_STORE_NAME, "readonly", (store) =>
    store.get(original.evidenceId),
  );
  if (!isEncryptedDocumentRecord(pending) || !sameMetadata(pending, original)) {
    throw new Error(PDF_VERIFY_ERROR);
  }
  let plain: ArrayBuffer;
  try {
    plain = await decryptBytes(pending.iv, pending.ciphertext, key, subtle);
  } catch {
    throw new Error(PDF_VERIFY_ERROR);
  }
  if (!bytesEqual(plain, original.bytes)) throw new Error(PDF_VERIFY_ERROR);
}

function swapInEncryptedReplacement(
  db: IDBDatabase,
  original: LegacyDocumentRecord,
  encrypted: EncryptedDocumentRecord,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction([STORE_NAME, PENDING_STORE_NAME], "readwrite");
    } catch (error) {
      reject(error);
      return;
    }
    let failure: unknown;
    let replaced = false;
    transaction.oncomplete = () => resolve(replaced);
    transaction.onerror = () =>
      reject(failure ?? transaction.error ?? new Error("The browser storage request failed."));
    transaction.onabort = () =>
      reject(failure ?? transaction.error ?? new Error("The browser storage request was cancelled."));
    try {
      const documents = transaction.objectStore(STORE_NAME);
      const pending = transaction.objectStore(PENDING_STORE_NAME);
      const readRequest = documents.get(original.evidenceId);
      readRequest.onerror = () => {
        failure = readRequest.error;
        try {
          transaction.abort();
        } catch {
          // The transaction may already be closed.
        }
      };
      readRequest.onsuccess = () => {
        try {
          const current = readRequest.result as unknown;
          if (isLegacyDocumentRecord(current) && sameDocumentRecord(current, original)) {
            documents.put(encrypted);
            replaced = true;
          }
          pending.delete(original.evidenceId);
        } catch (error) {
          failure = error;
          try {
            transaction.abort();
          } catch {
            // The transaction may already be closed.
          }
        }
      };
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // The transaction may already be closed.
      }
      reject(error);
    }
  });
}

async function migrateOneDocument(
  db: IDBDatabase,
  original: LegacyDocumentRecord,
  subtle: SubtleCrypto,
  key: CryptoKey,
): Promise<boolean> {
  await deletePendingQuietly(db, original.evidenceId);
  let encrypted: EncryptedDocumentRecord;
  try {
    encrypted = await encryptDocumentRecord(original, subtle, key);
  } catch {
    throw new Error("The saved PDF could not be encrypted. The original PDF was kept.");
  }
  await runStoreRequest(db, PENDING_STORE_NAME, "readwrite", (store) => store.put(encrypted));
  try {
    await verifyEncryptedReplacement(db, original, subtle, key);
    return await swapInEncryptedReplacement(db, original, encrypted);
  } catch (error) {
    await deletePendingQuietly(db, original.evidenceId);
    throw error;
  }
}

let migrationInFlight: Promise<number> | null = null;

async function migratePlaintextDocumentsInternal(): Promise<number> {
  const db = await openDb();
  try {
    const rawRecords = await runStoreRequest<unknown[]>(db, STORE_NAME, "readonly", (store) =>
      store.getAll(),
    );
    const legacyRecords = rawRecords.filter(isLegacyDocumentRecord);
    if (legacyRecords.length === 0) return 0;
    const subtle = requireSubtleCrypto(PDF_ENCRYPT_CRYPTO_ERROR);
    const key = await getOrCreateDocumentKey(subtle);
    let migrated = 0;
    for (const record of legacyRecords) {
      if (await migrateOneDocument(db, record, subtle, key)) migrated += 1;
    }
    return migrated;
  } finally {
    db.close();
  }
}

export function migratePlaintextDocuments(): Promise<number> {
  if (migrationInFlight) return migrationInFlight;
  const run = migratePlaintextDocumentsInternal().finally(() => {
    if (migrationInFlight === run) migrationInFlight = null;
  });
  migrationInFlight = run;
  return run;
}
