import { expect, test, type Page } from "@playwright/test";
import { fillablePdf, pdfOfExactSize, sha256 } from "./fixtures";
import {
  DOCUMENT_NAMES,
  EVIDENCE_IDS,
  downloadBuffer,
  openApp,
  openAttachStudio,
  openStudio,
  putStoredPdf,
  readDraftsDb,
  saveCurrentChanges,
  storedDocumentInfo,
} from "./support";

// DocumentStudio.tsx rejects uploads when file.size > MAX_PDF_BYTES.
const LIMIT_BYTES = 25 * 1024 * 1024;
const TOO_LARGE_MESSAGE = "This PDF is larger than 25 MB. Choose a smaller file.";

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

async function storedDocumentMeta(
  page: Page,
  evidenceId: string,
): Promise<{ fileName: string; size: number; fingerprint: string } | null> {
  return await page.evaluate(async (id) => {
    const storeUrl = "/src/lib/documents/store.ts";
    const store = await import(/* @vite-ignore */ storeUrl);
    const record = await store.getDocument(id);
    if (!record) return null;
    return {
      fileName: record.fileName as string,
      size: record.size as number,
      fingerprint: record.fingerprint as string,
    };
  }, evidenceId);
}

// Generated uploads stay in memory. Each test runs in a fresh browser context,
// and this cleanup also removes the generated PDF data from the page storage.
test.afterEach(async ({ page }) => {
  await page
    .evaluate(async () => {
      localStorage.clear();
      for (const name of ["tsa-compliance-documents", "tsa-compliance-drafts"]) {
        await new Promise<void>((resolve) => {
          const request = indexedDB.deleteDatabase(name);
          request.onsuccess = () => resolve();
          request.onerror = () => resolve();
          request.onblocked = () => resolve();
        });
      }
    })
    .catch(() => undefined);
});

test.describe("PDF upload size limit", () => {
  test("accepts a PDF one byte below 25 MB", async ({ page }) => {
    test.setTimeout(180_000);
    const bytes = pdfOfExactSize(LIMIT_BYTES - 1);
    await openApp(page);
    await openAttachStudio(page, DOCUMENT_NAMES.ev1);

    await chooseGeneratedFile(page, "Upload PDF", "below-limit.pdf", bytes);

    await expect(
      page.locator(".notice").filter({ hasText: "This PDF has a text layer but no form fields" }),
    ).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.locator(".doc-meta-row")).toContainText("below-limit.pdf");
    await expect(page.locator(".doc-meta-row")).toContainText("25.0 MB");
    await expect(page.locator(".doc-meta-row")).toContainText("1 page");

    const stored = await storedDocumentMeta(page, EVIDENCE_IDS.ev1);
    expect(stored).toEqual({
      fileName: "below-limit.pdf",
      size: LIMIT_BYTES - 1,
      fingerprint: sha256(bytes),
    });
  });

  test("accepts a PDF at the 25 MB limit", async ({ page }) => {
    test.setTimeout(180_000);
    const bytes = pdfOfExactSize(LIMIT_BYTES);
    await openApp(page);
    await openAttachStudio(page, DOCUMENT_NAMES.ev1);

    await chooseGeneratedFile(page, "Upload PDF", "at-limit.pdf", bytes);

    await expect(
      page.locator(".notice").filter({ hasText: "This PDF has a text layer but no form fields" }),
    ).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.locator(".doc-meta-row")).toContainText("at-limit.pdf");
    await expect(page.locator(".doc-meta-row")).toContainText("25.0 MB");
    await expect(page.locator(".doc-meta-row")).toContainText("1 page");

    const stored = await storedDocumentMeta(page, EVIDENCE_IDS.ev1);
    expect(stored).toEqual({
      fileName: "at-limit.pdf",
      size: LIMIT_BYTES,
      fingerprint: sha256(bytes),
    });
  });

  test("rejects a PDF one byte above 25 MB and keeps the existing PDF", async ({ page }) => {
    test.setTimeout(180_000);
    const original = await fillablePdf();
    const oversized = pdfOfExactSize(LIMIT_BYTES + 1);
    await openApp(page);
    await putStoredPdf(page, EVIDENCE_IDS.ev1, "existing.pdf", original);
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await page.getByLabel("business_name", { exact: true }).fill("Keep this value");
    await saveCurrentChanges(page);

    const dialogs: string[] = [];
    page.on("dialog", async (dialog) => {
      dialogs.push(dialog.type());
      await dialog.dismiss();
    });

    await chooseGeneratedFile(page, "Replace PDF", "too-large.pdf", oversized);

    await expect(
      page.getByRole("alert").filter({ hasText: TOO_LARGE_MESSAGE }),
    ).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(1);
    expect(dialogs).toEqual([]);

    await expect(page.getByRole("heading", { name: "Cannot process this PDF" })).toHaveCount(0);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".doc-meta-row")).toContainText("existing.pdf");
    await expect(page.locator(".doc-meta-row")).not.toContainText("too-large.pdf");
    await expect(page.locator(".doc-meta-row")).toContainText("1 page");
    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("Keep this value");
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");

    const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(stored?.fileName).toBe("existing.pdf");
    expect(stored?.size).toBe(original.length);
    expect(stored?.fingerprint).toBe(sha256(original));
    expect(stored?.bytes.equals(original)).toBe(true);
    expect((await readDraftsDb(page)).drafts).toHaveLength(1);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download original (unchanged)", exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("existing.pdf");
    expect((await downloadBuffer(download)).equals(original)).toBe(true);

    expect(await storedDocumentMeta(page, EVIDENCE_IDS.ev1)).toEqual({
      fileName: "existing.pdf",
      size: original.length,
      fingerprint: sha256(original),
    });
  });
});
