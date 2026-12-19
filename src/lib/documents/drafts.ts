import {
  DRAFT_STORE_NAME,
  KEY_ID,
  KEY_STORE_NAME,
  decryptBytes,
  encryptBytes,
  getOrCreateKey,
  openDraftDb,
  readStore,
  requireSubtleCrypto,
  writeStore,
} from "./encryption";
import type { FormFieldValue, OverlayField, StudioDraft } from "./types";

const STORAGE_ERROR = "Saved changes could not be stored in this browser. Your entries are still on this page.";
const INVALID_DRAFT = "Saved changes use a damaged or unsupported format.";
const ENCRYPTION_ERROR =
  "This browser cannot encrypt saved changes here. Open the app over HTTPS and try again.";

interface EncryptedDraft {
  evidenceId: string;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function invalidDraft(): never {
  throw new Error(INVALID_DRAFT);
}

function parseFormValue(raw: unknown): FormFieldValue {
  if (
    !isRecord(raw) ||
    typeof raw.text !== "string" ||
    typeof raw.checked !== "boolean" ||
    typeof raw.selected !== "string"
  ) {
    return invalidDraft();
  }
  return { text: raw.text, checked: raw.checked, selected: raw.selected };
}

function parseOverlayField(raw: unknown): OverlayField {
  if (
    !isRecord(raw) ||
    typeof raw.id !== "string" ||
    raw.id.length === 0 ||
    !isNonNegativeInteger(raw.page) ||
    !isFiniteNumber(raw.x) ||
    !isFiniteNumber(raw.y) ||
    !isFiniteNumber(raw.fontSize) ||
    typeof raw.label !== "string" ||
    typeof raw.value !== "string" ||
    (raw.kind !== "text" && raw.kind !== "check")
  ) {
    return invalidDraft();
  }
  return {
    id: raw.id,
    page: raw.page,
    x: raw.x,
    y: raw.y,
    fontSize: raw.fontSize,
    label: raw.label,
    value: raw.value,
    kind: raw.kind,
  };
}

function parseDraft(raw: unknown): StudioDraft {
  if (
    !isRecord(raw) ||
    raw.version !== 1 ||
    typeof raw.fingerprint !== "string" ||
    !isRecord(raw.formValues) ||
    !Array.isArray(raw.overlayFields) ||
    typeof raw.ocrText !== "string" ||
    !isNonNegativeInteger(raw.ocrSuggestionCount) ||
    typeof raw.ocrDone !== "boolean"
  ) {
    return invalidDraft();
  }
  const formValues = Object.fromEntries(
    Object.entries(raw.formValues).map(([name, value]) => [name, parseFormValue(value)]),
  );
  return {
    version: 1,
    fingerprint: raw.fingerprint,
    formValues,
    overlayFields: raw.overlayFields.map(parseOverlayField),
    ocrText: raw.ocrText,
    ocrSuggestionCount: raw.ocrSuggestionCount,
    ocrDone: raw.ocrDone,
  };
}

export async function saveDraft(evidenceId: string, draft: StudioDraft): Promise<void> {
  const subtle = requireSubtleCrypto(ENCRYPTION_ERROR);
  const db = await openDraftDb();
  try {
    const key = await getOrCreateKey(db, subtle, STORAGE_ERROR);
    const encoded = new TextEncoder().encode(JSON.stringify(draft));
    const { iv, ciphertext } = await encryptBytes(encoded, key, subtle);
    const record: EncryptedDraft = { evidenceId, iv, ciphertext };
    await writeStore(db, DRAFT_STORE_NAME, (store) => store.put(record), STORAGE_ERROR);
  } finally {
    db.close();
  }
}

export async function loadDraft(evidenceId: string): Promise<StudioDraft | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const subtle = crypto.subtle;
  const db = await openDraftDb();
  try {
    const record = await readStore<EncryptedDraft>(db, DRAFT_STORE_NAME, evidenceId);
    if (!record) return null;
    const storedKey = await readStore<{ id: string; key: CryptoKey }>(
      db,
      KEY_STORE_NAME,
      KEY_ID,
    );
    if (!storedKey?.key) throw new Error("Saved changes could not be unlocked in this browser.");
    const plain = await decryptBytes(record.iv, record.ciphertext, storedKey.key, subtle);
    return parseDraft(JSON.parse(new TextDecoder().decode(plain)));
  } finally {
    db.close();
  }
}

export async function deleteDraft(evidenceId: string): Promise<void> {
  await deleteDrafts([evidenceId]);
}

export async function deleteDrafts(evidenceIds: string[]): Promise<void> {
  if (evidenceIds.length === 0) return;
  const db = await openDraftDb();
  try {
    await writeStore(
      db,
      DRAFT_STORE_NAME,
      (store) => {
        let request = store.delete(evidenceIds[0]);
        for (const id of evidenceIds.slice(1)) request = store.delete(id);
        return request;
      },
      STORAGE_ERROR,
    );
  } finally {
    db.close();
  }
}
