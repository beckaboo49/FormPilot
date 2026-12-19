import { expect, type Download, type Locator, type Page } from "@playwright/test";
import path from "node:path";
import { getDocument as getPdfjsDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { sha256 } from "./fixtures";

export const EVIDENCE_IDS = {
  ev1: "ev-1",
  ev2: "ev-2",
  ev3: "ev-3",
  ev4: "ev-4",
  ev5: "ev-5",
} as const;

export const DOCUMENT_NAMES = {
  ev1: "Health and Safety Policy v3.pdf",
  ev2: "Public Liability Certificate 2026.pdf",
  ev3: "Fire Risk Assessment 2025.pdf",
  ev4: "Right to Work Records Index.pdf",
  ev5: "Q3 Payroll Tax Return.pdf",
} as const;

export const STORAGE_KEY = "tsa-compliance-evidence-v1";

export async function openApp(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.locator("h1")).toHaveText("Compliance dashboard");
}

export async function gotoEvidence(page: Page): Promise<void> {
  await page
    .getByRole("navigation", { name: "Main sections" })
    .getByRole("button", { name: "Evidence", exact: true })
    .click();
  await expect(page.locator("h1")).toHaveText("Evidence");
}

export async function gotoAppSection(page: Page, name: string): Promise<void> {
  await page
    .getByRole("navigation", { name: "Main sections" })
    .getByRole("button", { name, exact: true })
    .click();
}

export function evidenceRow(page: Page, documentName: string): Locator {
  return page.locator("tbody tr").filter({ hasText: documentName });
}

export async function openStudio(page: Page, documentName: string): Promise<void> {
  await gotoEvidence(page);
  const openButton = evidenceRow(page, documentName).getByRole("button", { name: "Open PDF" });
  await expect(openButton).toBeVisible();
  await openButton.click();
  await expect(page.getByRole("button", { name: "Back to evidence" })).toBeVisible();
}

export async function openAttachStudio(page: Page, documentName: string): Promise<void> {
  await gotoEvidence(page);
  const attachButton = evidenceRow(page, documentName).getByRole("button", { name: "Attach PDF" });
  await expect(attachButton).toBeVisible();
  await attachButton.click();
  await expect(page.getByRole("button", { name: "Back to evidence" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Upload PDF" })).toBeVisible();
}

export async function putStoredPdf(
  page: Page,
  evidenceId: string,
  fileName: string,
  bytes: Buffer,
): Promise<string> {
  const base64 = bytes.toString("base64");
  const fingerprint = await page.evaluate(
    async ({ evidenceId, fileName, base64 }) => {
      const storeUrl = "/src/lib/documents/store.ts";
      const utilsUrl = "/src/lib/documents/utils.ts";
      const store = await import(/* @vite-ignore */ storeUrl);
      const utils = await import(/* @vite-ignore */ utilsUrl);
      const raw = atob(base64);
      const view = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index += 1) view[index] = raw.charCodeAt(index);
      const fingerprint = await utils.sha256Hex(view.buffer);
      await store.putDocument({
        evidenceId,
        fileName,
        size: view.byteLength,
        fingerprint,
        bytes: view.buffer,
      });
      return fingerprint;
    },
    { evidenceId, fileName, base64 },
  );
  expect(fingerprint).toBe(sha256(bytes));
  return fingerprint;
}

export async function storedDocumentInfo(
  page: Page,
  evidenceId: string,
): Promise<{ fileName: string; size: number; fingerprint: string; bytes: Buffer } | null> {
  const result = await page.evaluate(async (id) => {
    const storeUrl = "/src/lib/documents/store.ts";
    const store = await import(/* @vite-ignore */ storeUrl);
    const record = await store.getDocument(id);
    if (!record) return null;
    const bytes = new Uint8Array(record.bytes);
    let binary = "";
    for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
    return {
      fileName: record.fileName as string,
      size: record.size as number,
      fingerprint: record.fingerprint as string,
      base64: btoa(binary),
    };
  }, evidenceId);
  if (!result) return null;
  return {
    fileName: result.fileName,
    size: result.size,
    fingerprint: result.fingerprint,
    bytes: Buffer.from(result.base64, "base64"),
  };
}

export interface DocumentsDbInfo {
  records: {
    evidenceId: string;
    fileName: string;
    size: number;
    fingerprint: string;
    hasPlaintextBytes: boolean;
    plaintextLatin1: string | null;
    ivLength: number | null;
    ivHex: string | null;
    ciphertextByteLength: number | null;
    ciphertextLatin1: string | null;
  }[];
  pendingEvidenceIds: string[];
}

export async function readDocumentsDb(page: Page): Promise<DocumentsDbInfo> {
  return await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tsa-compliance-documents", 2);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains("documents")) {
          database.createObjectStore("documents", { keyPath: "evidenceId" });
        }
        if (!database.objectStoreNames.contains("pending")) {
          database.createObjectStore("pending", { keyPath: "evidenceId" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const toLatin1 = (buffer: ArrayBuffer): string => {
      const bytes = new Uint8Array(buffer);
      let latin1 = "";
      for (let index = 0; index < bytes.length; index += 1) {
        latin1 += String.fromCharCode(bytes[index]);
      }
      return latin1;
    };
    try {
      const tx = db.transaction(["documents", "pending"], "readonly");
      const documentsRequest = tx.objectStore("documents").getAll();
      const pendingRequest = tx.objectStore("pending").getAllKeys();
      const documents = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
        documentsRequest.onsuccess = () => resolve(documentsRequest.result);
        documentsRequest.onerror = () => reject(documentsRequest.error);
      });
      const pendingKeys = await new Promise<IDBValidKey[]>((resolve, reject) => {
        pendingRequest.onsuccess = () => resolve(pendingRequest.result);
        pendingRequest.onerror = () => reject(pendingRequest.error);
      });
      return {
        records: documents.map((record) => {
          const bytes = record.bytes instanceof ArrayBuffer ? record.bytes : null;
          const ciphertext =
            record.ciphertext instanceof ArrayBuffer ? record.ciphertext : null;
          const iv = record.iv;
          const ivBytes =
            iv instanceof Uint8Array || iv instanceof ArrayBuffer ? new Uint8Array(iv) : null;
          return {
            evidenceId: String(record.evidenceId),
            fileName: String(record.fileName),
            size: Number(record.size),
            fingerprint: String(record.fingerprint),
            hasPlaintextBytes: bytes !== null,
            plaintextLatin1: bytes ? toLatin1(bytes) : null,
            ivLength: ivBytes?.byteLength ?? null,
            ivHex: ivBytes
              ? Array.from(ivBytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
              : null,
            ciphertextByteLength: ciphertext?.byteLength ?? null,
            ciphertextLatin1: ciphertext ? toLatin1(ciphertext) : null,
          };
        }),
        pendingEvidenceIds: pendingKeys.map((key) => String(key)),
      };
    } finally {
      db.close();
    }
  });
}

export async function putLegacyStoredPdf(
  page: Page,
  evidenceId: string,
  fileName: string,
  bytes: Buffer,
): Promise<string> {
  const base64 = bytes.toString("base64");
  const fingerprint = sha256(bytes);
  await page.evaluate(
    async ({ evidenceId, fileName, fingerprint, base64 }) => {
      const raw = atob(base64);
      const view = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index += 1) view[index] = raw.charCodeAt(index);
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("tsa-compliance-documents", 2);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains("documents")) {
            database.createObjectStore("documents", { keyPath: "evidenceId" });
          }
          if (!database.objectStoreNames.contains("pending")) {
            database.createObjectStore("pending", { keyPath: "evidenceId" });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("documents", "readwrite");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
          tx.objectStore("documents").put({
            evidenceId,
            fileName,
            size: view.byteLength,
            fingerprint,
            bytes: view.buffer,
          });
        });
      } finally {
        db.close();
      }
    },
    { evidenceId, fileName, fingerprint, base64 },
  );
  return fingerprint;
}

export interface DraftsDbInfo {
  drafts: {
    evidenceId: string;
    ivLength: number;
    ciphertextByteLength: number;
    ciphertextLatin1: string;
  }[];
  keys: {
    id: string;
    type: string;
    extractable: boolean;
    algorithm: { name: string; length: number } | null;
    usages: string[];
  }[];
}

export async function readDraftsDb(page: Page): Promise<DraftsDbInfo> {
  return await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("tsa-compliance-drafts", 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains("drafts")) {
          database.createObjectStore("drafts", { keyPath: "evidenceId" });
        }
        if (!database.objectStoreNames.contains("keys")) {
          database.createObjectStore("keys", { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const tx = db.transaction(["drafts", "keys"], "readonly");
      const draftsRequest = tx.objectStore("drafts").getAll();
      const keysRequest = tx.objectStore("keys").getAll();
      const drafts = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
        draftsRequest.onsuccess = () => resolve(draftsRequest.result);
        draftsRequest.onerror = () => reject(draftsRequest.error);
      });
      const keys = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
        keysRequest.onsuccess = () => resolve(keysRequest.result);
        keysRequest.onerror = () => reject(keysRequest.error);
      });
      return {
        drafts: drafts.map((record) => {
          const ciphertext = new Uint8Array(record.ciphertext as ArrayBuffer);
          let latin1 = "";
          for (let index = 0; index < ciphertext.length; index += 1) {
            latin1 += String.fromCharCode(ciphertext[index]);
          }
          const iv = record.iv as Uint8Array | ArrayBuffer;
          return {
            evidenceId: String(record.evidenceId),
            ivLength: iv instanceof Uint8Array ? iv.byteLength : new Uint8Array(iv).byteLength,
            ciphertextByteLength: ciphertext.byteLength,
            ciphertextLatin1: latin1,
          };
        }),
        keys: keys.map((entry) => {
          const key = entry.key as CryptoKey;
          return {
            id: String(entry.id),
            type: key.type,
            extractable: key.extractable,
            algorithm: { name: key.algorithm.name, length: (key.algorithm as AesKeyAlgorithm).length },
            usages: [...key.usages],
          };
        }),
      };
    } finally {
      db.close();
    }
  });
}

export async function downloadBuffer(download: Download): Promise<Buffer> {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export async function saveCurrentChanges(page: Page): Promise<void> {
  const saveButton = page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" });
  await expect(saveButton).toBeEnabled();
  await saveButton.click();
  await expect(page.locator(".doc-save-bar")).toContainText("Changes saved");
}

export async function addTextOverlay(page: Page, label: string, value: string): Promise<void> {
  await page.getByRole("button", { name: "Add text field", exact: true }).click();
  await page.getByLabel("Label (for your reference)").fill(label);
  await page.getByLabel("Value to place on the page").fill(value);
}

export async function putMalformedDraft(
  page: Page,
  evidenceId: string,
  draft: Record<string, unknown>,
): Promise<void> {
  await page.evaluate(
    async ({ evidenceId, draft }) => {
      const draftsUrl = "/src/lib/documents/drafts.ts";
      const drafts = await import(/* @vite-ignore */ draftsUrl);
      await drafts.saveDraft(evidenceId, draft);
    },
    { evidenceId, draft },
  );
}

export async function dispatchBeforeUnload(page: Page): Promise<{
  defaultPrevented: boolean;
  returnValue: unknown;
}> {
  return await page.evaluate(() => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return {
      defaultPrevented: event.defaultPrevented,
      returnValue: (event as BeforeUnloadEvent).returnValue,
    };
  });
}

export async function expectNoBeforeUnloadWarning(page: Page): Promise<void> {
  await expect
    .poll(async () => (await dispatchBeforeUnload(page)).defaultPrevented)
    .toBe(false);
}

export async function extractPdfText(bytes: Buffer): Promise<string> {
  const doc = await getPdfjsDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    standardFontDataUrl: `${path.resolve("node_modules/pdfjs-dist/standard_fonts")}/`,
  }).promise;
  try {
    let text = "";
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      text += `${content.items
        .map((item: { str?: string }) => item.str ?? "")
        .join(" ")}\n`;
    }
    return text;
  } finally {
    await doc.destroy();
  }
}

export async function findViteDepUrl(page: Page, name: string): Promise<string> {
  return await page.evaluate((depName) => {
    const pattern = new RegExp(`/node_modules/\\.vite/deps/${depName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.js`);
    const entry = performance
      .getEntriesByType("resource")
      .map((item) => item.name)
      .find((url) => pattern.test(url));
    if (!entry) throw new Error(`Could not find optimized dependency ${depName}`);
    return entry;
  }, name);
}
