import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { fillablePdf, sha256 } from "./fixtures";
import {
  DOCUMENT_NAMES,
  EVIDENCE_IDS,
  downloadBuffer,
  openApp,
  openAttachStudio,
  openStudio,
  putLegacyStoredPdf,
  putStoredPdf,
  readDocumentsDb,
  readDraftsDb,
  saveCurrentChanges,
  storedDocumentInfo,
} from "./support";

const ENCRYPT_CRYPTO_MESSAGE =
  "This browser cannot encrypt PDF files here. Open the app over HTTPS and try again.";
const DECRYPT_ERROR =
  "The saved PDF could not be decrypted. The stored file may be damaged or changed. It was not removed.";
const VERIFY_ERROR = "The encrypted PDF copy could not be verified. The original PDF was kept.";

async function chooseGeneratedFile(
  page: Page,
  buttonName: string,
  fileName: string,
  bytes: Buffer,
): Promise<void> {
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: buttonName, exact: true }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: fileName, mimeType: "application/pdf", buffer: bytes });
}

async function setWebCryptoAvailable(page: Page, available: boolean): Promise<void> {
  await page.evaluate((shouldBeAvailable) => {
    const scope = window as unknown as { __origSubtleDescriptor?: PropertyDescriptor };
    if (!scope.__origSubtleDescriptor) {
      scope.__origSubtleDescriptor = Object.getOwnPropertyDescriptor(Crypto.prototype, "subtle");
    }
    if (shouldBeAvailable) {
      if (scope.__origSubtleDescriptor) {
        Object.defineProperty(Crypto.prototype, "subtle", scope.__origSubtleDescriptor);
      }
      return;
    }
    Object.defineProperty(Crypto.prototype, "subtle", {
      configurable: true,
      get: () => undefined,
    });
  }, available);
}

async function setDecryptFailure(page: Page, fail: boolean): Promise<void> {
  await page.evaluate((shouldFail) => {
    const scope = window as unknown as {
      __origSubtleDecrypt?: typeof SubtleCrypto.prototype.decrypt;
    };
    if (!scope.__origSubtleDecrypt) {
      scope.__origSubtleDecrypt = SubtleCrypto.prototype.decrypt;
    }
    if (shouldFail) {
      SubtleCrypto.prototype.decrypt = (() =>
        Promise.reject(
          new DOMException("Test verification failure", "OperationError"),
        )) as typeof SubtleCrypto.prototype.decrypt;
    } else if (scope.__origSubtleDecrypt) {
      SubtleCrypto.prototype.decrypt = scope.__origSubtleDecrypt;
    }
  }, fail);
}

async function runMigration(page: Page): Promise<number> {
  return await page.evaluate(async () => {
    const storeUrl = "/src/lib/documents/store.ts";
    const store = await import(/* @vite-ignore */ storeUrl);
    return (await store.migratePlaintextDocuments()) as number;
  });
}

async function loadDraft(page: Page, evidenceId: string): Promise<unknown> {
  return await page.evaluate(async (id) => {
    const draftsUrl = "/src/lib/documents/drafts.ts";
    const drafts = await import(/* @vite-ignore */ draftsUrl);
    return await drafts.loadDraft(id);
  }, evidenceId);
}

async function saveRawDraft(page: Page, evidenceId: string, marker: string): Promise<void> {
  await page.evaluate(
    async ({ evidenceId, marker }) => {
      const draftsUrl = "/src/lib/documents/drafts.ts";
      const drafts = await import(/* @vite-ignore */ draftsUrl);
      await drafts.saveDraft(evidenceId, {
        version: 1,
        fingerprint: "fp-draft-check",
        formValues: { business_name: { text: marker, checked: false, selected: "" } },
        overlayFields: [],
        ocrText: "",
        ocrSuggestionCount: 0,
        ocrDone: false,
      });
    },
    { evidenceId, marker },
  );
}

test.describe("encrypted document storage", () => {
  test("stores an uploaded PDF as ciphertext and keeps it editable, previewable and downloadable", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const original = await fillablePdf();
    const draftMarker = "Existing draft stays readable 5921";
    await openApp(page);
    await saveRawDraft(page, EVIDENCE_IDS.ev2, draftMarker);
    const draftBefore = await loadDraft(page, EVIDENCE_IDS.ev2);
    expect(draftBefore).toMatchObject({
      formValues: { business_name: { text: draftMarker } },
    });

    await openAttachStudio(page, DOCUMENT_NAMES.ev1);
    await chooseGeneratedFile(page, "Upload PDF", "encrypted-upload.pdf", original);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);

    const db = await readDocumentsDb(page);
    expect(db.pendingEvidenceIds).toEqual([]);
    expect(db.records).toHaveLength(1);
    const stored = db.records[0];
    expect(stored.evidenceId).toBe(EVIDENCE_IDS.ev1);
    expect(stored.fileName).toBe("encrypted-upload.pdf");
    expect(stored.size).toBe(original.length);
    expect(stored.fingerprint).toBe(sha256(original));
    expect(stored.hasPlaintextBytes).toBe(false);
    expect(stored.plaintextLatin1).toBeNull();
    expect(stored.ivLength).toBe(12);
    expect(stored.ciphertextByteLength).toBeGreaterThan(original.length);
    expect(stored.ciphertextLatin1).not.toContain("%PDF-");
    expect(stored.ciphertextLatin1).not.toContain("business_name");

    const draftsDb = await readDraftsDb(page);
    expect(draftsDb.keys).toHaveLength(1);
    expect(draftsDb.keys[0]).toMatchObject({
      id: "studio-draft-key",
      type: "secret",
      extractable: false,
      algorithm: { name: "AES-GCM", length: 256 },
    });
    expect([...draftsDb.keys[0].usages].sort()).toEqual(["decrypt", "encrypt"]);
    expect(draftsDb.drafts.map((item) => item.evidenceId)).toEqual([EVIDENCE_IDS.ev2]);
    expect(await loadDraft(page, EVIDENCE_IDS.ev2)).toEqual(draftBefore);

    const loaded = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(loaded?.fileName).toBe("encrypted-upload.pdf");
    expect(loaded?.size).toBe(original.length);
    expect(loaded?.fingerprint).toBe(sha256(original));
    expect(loaded?.bytes.equals(original)).toBe(true);

    const [originalDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download original (unchanged)", exact: true }).click(),
    ]);
    expect(originalDownload.suggestedFilename()).toBe("encrypted-upload.pdf");
    expect((await downloadBuffer(originalDownload)).equals(original)).toBe(true);

    const marker = "Encrypted PDF form value 7341";
    await page.getByLabel("business_name", { exact: true }).fill(marker);
    await saveCurrentChanges(page);
    await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
    await expect(page.getByRole("button", { name: "Download completed PDF" })).toBeVisible();

    const [completedDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download completed PDF", exact: true }).click(),
    ]);
    expect(completedDownload.suggestedFilename()).toBe("completed-encrypted-upload.pdf");
    const completed = await PDFDocument.load(await downloadBuffer(completedDownload));
    expect(completed.getForm().getTextField("business_name").getText()).toBe(marker);

    const storedAfter = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(storedAfter?.bytes.equals(original)).toBe(true);
  });

  test("uses a fresh random IV for each encryption of the same PDF", async ({ page }) => {
    await openApp(page);
    const original = await fillablePdf();
    await putStoredPdf(page, EVIDENCE_IDS.ev1, "same.pdf", original);
    const first = (await readDocumentsDb(page)).records[0];
    await putStoredPdf(page, EVIDENCE_IDS.ev1, "same.pdf", original);
    const second = (await readDocumentsDb(page)).records[0];
    expect(first.ivLength).toBe(12);
    expect(second.ivLength).toBe(12);
    expect(second.ivHex).not.toBe(first.ivHex);
    expect(second.ciphertextLatin1).not.toBe(first.ciphertextLatin1);
    expect((await storedDocumentInfo(page, EVIDENCE_IDS.ev1))?.bytes.equals(original)).toBe(true);
  });

  test("migrates existing plaintext documents and keeps drafts readable", async ({ page }) => {
    test.setTimeout(120_000);
    const original = await fillablePdf();
    const marker = "Saved draft stays readable 8102";
    await openApp(page);
    await saveRawDraft(page, EVIDENCE_IDS.ev1, marker);
    const draftBefore = await loadDraft(page, EVIDENCE_IDS.ev1);
    const draftsBefore = await readDraftsDb(page);
    const fingerprint = await putLegacyStoredPdf(
      page,
      EVIDENCE_IDS.ev1,
      "legacy.pdf",
      original,
    );

    const legacy = await readDocumentsDb(page);
    expect(legacy.records[0].hasPlaintextBytes).toBe(true);
    expect(legacy.records[0].plaintextLatin1).toContain("%PDF-");

    await page.reload();
    await expect(page.locator("h1")).toHaveText("Compliance dashboard");
    await expect
      .poll(async () => {
        const record = (await readDocumentsDb(page)).records[0];
        return record?.hasPlaintextBytes;
      })
      .toBe(false);

    const migrated = await readDocumentsDb(page);
    expect(migrated.pendingEvidenceIds).toEqual([]);
    expect(migrated.records).toHaveLength(1);
    expect(migrated.records[0]).toMatchObject({
      evidenceId: EVIDENCE_IDS.ev1,
      fileName: "legacy.pdf",
      size: original.length,
      fingerprint,
      hasPlaintextBytes: false,
      plaintextLatin1: null,
      ivLength: 12,
    });
    expect(migrated.records[0].ciphertextLatin1).not.toContain("%PDF-");

    const loaded = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(loaded).toEqual({
      fileName: "legacy.pdf",
      size: original.length,
      fingerprint,
      bytes: original,
    });

    const draftsAfter = await readDraftsDb(page);
    expect(draftsAfter.keys).toHaveLength(1);
    expect(draftsAfter.keys[0].id).toBe("studio-draft-key");
    expect(draftsAfter.drafts).toEqual(draftsBefore.drafts);
    expect(await loadDraft(page, EVIDENCE_IDS.ev1)).toEqual(draftBefore);

    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("keeps the original plaintext record when migration verification fails", async ({
    page,
  }) => {
    const original = await fillablePdf();
    await openApp(page);
    const fingerprint = await putLegacyStoredPdf(
      page,
      EVIDENCE_IDS.ev1,
      "legacy.pdf",
      original,
    );
    await setDecryptFailure(page, true);
    const failure = await page.evaluate(async () => {
      const storeUrl = "/src/lib/documents/store.ts";
      const store = await import(/* @vite-ignore */ storeUrl);
      try {
        await store.migratePlaintextDocuments();
        return { rejected: false, message: "" };
      } catch (error) {
        return {
          rejected: true,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    });
    expect(failure.rejected).toBe(true);
    expect(failure.message).toBe(VERIFY_ERROR);

    const rawAfterFailure = await readDocumentsDb(page);
    expect(rawAfterFailure.pendingEvidenceIds).toEqual([]);
    expect(rawAfterFailure.records).toHaveLength(1);
    expect(rawAfterFailure.records[0]).toMatchObject({
      evidenceId: EVIDENCE_IDS.ev1,
      fileName: "legacy.pdf",
      size: original.length,
      fingerprint,
      hasPlaintextBytes: true,
      plaintextLatin1: original.toString("latin1"),
      ivLength: null,
      ciphertextByteLength: null,
    });
    const stillReadable = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(stillReadable?.bytes.equals(original)).toBe(true);

    await setDecryptFailure(page, false);
    expect(await runMigration(page)).toBe(1);
    const migrated = await readDocumentsDb(page);
    expect(migrated.pendingEvidenceIds).toEqual([]);
    expect(migrated.records[0].hasPlaintextBytes).toBe(false);
    expect(migrated.records[0].ivLength).toBe(12);
    expect((await storedDocumentInfo(page, EVIDENCE_IDS.ev1))?.bytes.equals(original)).toBe(true);
  });

  test("reports unavailable Web Crypto and keeps the existing encrypted PDF", async ({ page }) => {
    const original = await fillablePdf();
    const replacement = await fillablePdf(2);
    await openApp(page);
    await putStoredPdf(page, EVIDENCE_IDS.ev1, "existing.pdf", original);
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();

    await setWebCryptoAvailable(page, false);
    page.once("dialog", (dialog) => dialog.accept());
    await chooseGeneratedFile(page, "Replace PDF", "replacement.pdf", replacement);

    await expect(page.getByRole("alert").filter({ hasText: ENCRYPT_CRYPTO_MESSAGE })).toBeVisible();
    await expect(page.locator(".doc-meta-row")).toContainText("existing.pdf");
    const raw = await readDocumentsDb(page);
    expect(raw.records).toHaveLength(1);
    expect(raw.records[0].evidenceId).toBe(EVIDENCE_IDS.ev1);
    expect(raw.records[0].hasPlaintextBytes).toBe(false);
    expect(raw.records[0].plaintextLatin1).toBeNull();
    expect(raw.records[0].ivLength).toBe(12);
    await setWebCryptoAvailable(page, true);
    const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(stored?.fileName).toBe("existing.pdf");
    expect(stored?.bytes.equals(original)).toBe(true);
  });

  test("rejects new uploads when Web Crypto is unavailable and stores no plaintext", async ({
    page,
  }) => {
    const original = await fillablePdf();
    await openApp(page);
    await openAttachStudio(page, DOCUMENT_NAMES.ev1);
    await setWebCryptoAvailable(page, false);
    await chooseGeneratedFile(page, "Upload PDF", "no-crypto.pdf", original);

    await expect(page.getByRole("alert").filter({ hasText: ENCRYPT_CRYPTO_MESSAGE })).toBeVisible();
    await expect(page.getByRole("button", { name: "Upload PDF", exact: true })).toBeVisible();
    const raw = await readDocumentsDb(page);
    expect(raw.records).toEqual([]);
    expect(raw.pendingEvidenceIds).toEqual([]);
  });

  test("shows a clear error for a damaged encrypted PDF and keeps the record", async ({ page }) => {
    const original = await fillablePdf();
    await openApp(page);
    await putStoredPdf(page, EVIDENCE_IDS.ev1, "encrypted.pdf", original);
    await page.evaluate(async (evidenceId) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("tsa-compliance-documents", 2);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("documents", "readwrite");
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
          const store = tx.objectStore("documents");
          const getRequest = store.get(evidenceId);
          getRequest.onerror = () => reject(getRequest.error);
          getRequest.onsuccess = () => {
            const record = getRequest.result as {
              evidenceId: string;
              fileName: string;
              size: number;
              fingerprint: string;
              iv: Uint8Array;
              ciphertext: ArrayBuffer;
            };
            const ciphertext = record.ciphertext.slice(0);
            new Uint8Array(ciphertext)[0] ^= 0xff;
            store.put({ ...record, ciphertext });
          };
        });
      } finally {
        db.close();
      }
    }, EVIDENCE_IDS.ev1);

    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.getByRole("alert").filter({ hasText: DECRYPT_ERROR })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Cannot process this PDF" })).toHaveCount(0);
    const raw = await readDocumentsDb(page);
    expect(raw.records).toHaveLength(1);
    expect(raw.records[0].hasPlaintextBytes).toBe(false);
    expect(raw.records[0].ivLength).toBe(12);
    expect(raw.pendingEvidenceIds).toEqual([]);
  });
});
