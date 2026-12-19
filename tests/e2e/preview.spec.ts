import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { fillablePdf, signatureOnlyPdf, textOnlyPdf } from "./fixtures";
import {
  DOCUMENT_NAMES,
  EVIDENCE_IDS,
  addTextOverlay,
  downloadBuffer,
  extractPdfText,
  findViteDepUrl,
  openApp,
  openStudio,
  putStoredPdf,
  readDraftsDb,
  saveCurrentChanges,
  storedDocumentInfo,
} from "./support";

async function setPdfSaveDelay(page: Page, delayMs: number): Promise<void> {
  const depUrl = await findViteDepUrl(page, "pdf-lib");
  await page.evaluate(
    async ({ depUrl, delayMs }) => {
      const scope = window as unknown as {
        __pdfSaveDelay?: number;
        __origPdfSave?: (...args: unknown[]) => Promise<Uint8Array>;
      };
      const dep = await import(/* @vite-ignore */ depUrl);
      if (!scope.__origPdfSave) {
        const original = dep.PDFDocument.prototype.save;
        scope.__origPdfSave = original;
        dep.PDFDocument.prototype.save = async function (
          this: unknown,
          ...args: unknown[]
        ) {
          const delay = scope.__pdfSaveDelay ?? 0;
          if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
          return original.apply(this, args);
        };
      }
      scope.__pdfSaveDelay = delayMs;
    },
    { depUrl, delayMs },
  );
}

async function setPdfSaveFailure(page: Page, message: string | null): Promise<void> {
  const depUrl = await findViteDepUrl(page, "pdf-lib");
  await page.evaluate(
    async ({ depUrl, message }) => {
      const scope = window as unknown as {
        __pdfSaveError?: string | null;
        __origPdfSaveError?: (...args: unknown[]) => Promise<Uint8Array>;
      };
      const dep = await import(/* @vite-ignore */ depUrl);
      if (!scope.__origPdfSaveError) {
        const original = dep.PDFDocument.prototype.save;
        scope.__origPdfSaveError = original;
        dep.PDFDocument.prototype.save = async function (this: unknown, ...args: unknown[]) {
          if (scope.__pdfSaveError) throw new Error(scope.__pdfSaveError);
          return original.apply(this, args);
        };
      }
      scope.__pdfSaveError = message;
    },
    { depUrl, message },
  );
}

async function setPdfFlattenFailure(page: Page, fail: boolean): Promise<void> {
  const depUrl = await findViteDepUrl(page, "pdf-lib");
  await page.evaluate(
    async ({ depUrl, fail }) => {
      const scope = window as unknown as {
        __failPdfFlatten?: boolean;
        __origPdfFlatten?: (...args: unknown[]) => unknown;
      };
      const dep = await import(/* @vite-ignore */ depUrl);
      if (!scope.__origPdfFlatten) {
        const probe = await dep.PDFDocument.create();
        const form = probe.getForm();
        const formProto = Object.getPrototypeOf(form) as {
          flatten: (...args: unknown[]) => unknown;
        };
        const original = formProto.flatten;
        scope.__origPdfFlatten = original;
        formProto.flatten = function (this: unknown, ...args: unknown[]) {
          if (scope.__failPdfFlatten) throw new Error("Test flatten failure.");
          return original.apply(this, args);
        };
      }
      scope.__failPdfFlatten = fail;
    },
    { depUrl, fail },
  );
}

async function downloadWithButton(
  page: Page,
  buttonName: string,
): Promise<{ filename: string; buffer: Buffer }> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: buttonName, exact: true }).click(),
  ]);
  return { filename: download.suggestedFilename(), buffer: await downloadBuffer(download) };
}

async function openFillableStudio(page: Page, key: keyof typeof EVIDENCE_IDS, fileName: string) {
  const bytes = await fillablePdf();
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS[key], fileName, bytes);
  await openStudio(page, DOCUMENT_NAMES[key]);
  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
  return bytes;
}

test("marks a preview stale when an entry changes and hides the download", async ({ page }) => {
  await openFillableStudio(page, "ev1", "fillable.pdf");
  const input = page.getByLabel("business_name", { exact: true });
  await input.fill("First value");
  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
  const downloadButton = page.getByRole("button", { name: "Download completed PDF" });
  await expect(downloadButton).toBeVisible();
  await expect(page.locator(".doc-preview-pages .pdf-canvas-status")).toHaveCount(0);

  await input.fill("Second value");
  const staleNotice = page.locator(".notice").filter({
    hasText: "Your entries changed after this preview.",
  });
  await expect(staleNotice).toBeVisible();
  await expect(downloadButton).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Preview completed PDF again" })).toBeVisible();

  await page.getByRole("button", { name: "Preview completed PDF again" }).click();
  await expect(downloadButton).toBeVisible();
  await expect(staleNotice).toHaveCount(0);
});

test("does not offer a download for a preview built while entries changed", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  const original = await openFillableStudio(page, "ev1", "fillable.pdf");
  const input = page.getByLabel("business_name", { exact: true });
  await input.fill("Original value");
  await setPdfSaveDelay(page, 1200);

  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
  await expect(page.getByRole("button", { name: "Building preview…" })).toBeVisible();
  await input.fill("Changed during build");

  await expect(
    page.getByRole("button", { name: "Preview completed PDF again" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    page.locator(".notice").filter({ hasText: "Your entries changed after this preview." }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Download completed PDF" })).toHaveCount(0);

  await setPdfSaveDelay(page, 0);
  await page.getByRole("button", { name: "Preview completed PDF again" }).click();
  await expect(page.getByRole("button", { name: "Download completed PDF" })).toBeVisible();
  await expect(
    page.locator(".notice").filter({ hasText: "Your entries changed after this preview." }),
  ).toHaveCount(0);

  const download = await downloadWithButton(page, "Download completed PDF");
  expect(download.filename).toBe("completed-fillable.pdf");
  const parsed = await PDFDocument.load(download.buffer);
  expect(parsed.getForm().getTextField("business_name").getText()).toBe("Changed during build");

  const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
  expect(stored?.bytes.equals(original)).toBe(true);
  expect(pageErrors).toEqual([]);
});

test("cancels an in-flight preview build when the PDF is replaced", async ({ page }) => {
  test.setTimeout(90_000);
  const replacement = await fillablePdf();
  await openFillableStudio(page, "ev1", "fillable.pdf");
  await page.getByLabel("business_name", { exact: true }).fill("Old preview value");
  await setPdfSaveDelay(page, 900);
  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
  await expect(page.getByRole("button", { name: "Building preview…" })).toBeVisible();

  await page.getByRole("button", { name: "Replace PDF", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const chooserPromise = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  const chooser = await chooserPromise;
  page.once("dialog", (confirm) => void confirm.accept());
  await chooser.setFiles({
    name: "replacement.pdf",
    mimeType: "application/pdf",
    buffer: replacement,
  });
  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible({
    timeout: 20_000,
  });
  await setPdfSaveDelay(page, 0);

  await page.waitForTimeout(2500);
  await expect(page.getByRole("button", { name: "Building preview…" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Download completed PDF" })).toHaveCount(0);
  await expect(page.locator(".doc-preview-pages")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Preview completed PDF", exact: true })).toBeVisible();
  await expect(
    page.locator(".notice").filter({ hasText: "Your entries changed after this preview." }),
  ).toHaveCount(0);
  await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("");

  const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
  expect(stored?.fileName).toBe("replacement.pdf");
  expect(stored?.bytes.equals(replacement)).toBe(true);
});

test("downloads a valid completed PDF with filled fields and leaves the original unchanged", async ({
  page,
}) => {
  const original = await openFillableStudio(page, "ev1", "fillable.pdf");
  await page.getByLabel("business_name", { exact: true }).fill("Acme Ltd");
  await page.getByLabel("contact_email", { exact: true }).fill("info@example.com");
  await page.getByLabel("notes", { exact: true }).fill("Note text 123");
  await page.getByLabel("sector", { exact: true }).selectOption("Retail");
  await page.getByLabel("size", { exact: true }).selectOption("Small");
  await page.getByLabel("agree", { exact: true }).check();
  await expect(page.getByLabel("reference", { exact: true })).toBeDisabled();
  await expect(page.getByLabel("reference", { exact: true })).toHaveValue("REF-001");

  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
  await expect(page.getByRole("button", { name: "Download completed PDF" })).toBeVisible();
  await expect(page.locator(".doc-preview-pages .pdf-canvas-status")).toHaveCount(0);

  const completed = await downloadWithButton(page, "Download completed PDF");
  expect(completed.filename).toBe("completed-fillable.pdf");
  expect(completed.buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  const parsed = await PDFDocument.load(completed.buffer);
  const form = parsed.getForm();
  expect(parsed.getPageCount()).toBe(1);
  expect(form.getTextField("business_name").getText()).toBe("Acme Ltd");
  expect(form.getTextField("contact_email").getText()).toBe("info@example.com");
  expect(form.getTextField("notes").getText()).toBe("Note text 123");
  expect(form.getDropdown("sector").getSelected()).toEqual(["Retail"]);
  expect(form.getRadioGroup("size").getSelected()).toBe("Small");
  expect(form.getCheckBox("agree").isChecked()).toBe(true);
  expect(form.getTextField("reference").getText()).toBe("REF-001");

  const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
  expect(stored?.bytes.equals(original)).toBe(true);
  const originalDoc = await PDFDocument.load(stored!.bytes);
  expect(originalDoc.getForm().getTextField("business_name").getText()).toBeUndefined();
  expect(originalDoc.getForm().getCheckBox("agree").isChecked()).toBe(false);

  const originalDownload = await downloadWithButton(page, "Download original (unchanged)");
  expect(originalDownload.filename).toBe("fillable.pdf");
  expect(originalDownload.buffer.equals(original)).toBe(true);
});

test("builds an overlay-only preview for a text PDF with no form fields", async ({ page }) => {
  const original = await textOnlyPdf();
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev2, "text-only.pdf", original);
  await openStudio(page, DOCUMENT_NAMES.ev2);
  await expect(
    page.locator(".notice").filter({ hasText: "This PDF has a text layer but no form fields" }),
  ).toBeVisible();

  await addTextOverlay(page, "Business name", "Overlay value 123");
  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
  await expect(page.getByRole("button", { name: "Download completed PDF" })).toBeVisible();
  await expect(page.locator(".doc-preview-pages .pdf-canvas-status")).toHaveCount(0);

  const download = await downloadWithButton(page, "Download completed PDF");
  expect(download.filename).toBe("completed-text-only.pdf");
  const parsed = await PDFDocument.load(download.buffer);
  expect(parsed.getPageCount()).toBe(1);
  expect(await extractPdfText(download.buffer)).toContain("Overlay value 123");

  const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev2);
  expect(stored?.bytes.equals(original)).toBe(true);
});

test("marks an overlay preview stale when the marker is dragged", async ({ page }) => {
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev2, "text-only.pdf", await textOnlyPdf());
  await openStudio(page, DOCUMENT_NAMES.ev2);
  await expect(
    page.locator(".notice").filter({ hasText: "This PDF has a text layer but no form fields" }),
  ).toBeVisible();

  await addTextOverlay(page, "Business name", "Drag overlay value");
  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
  const downloadButton = page.getByRole("button", { name: "Download completed PDF" });
  await expect(downloadButton).toBeVisible();

  const marker = page.locator(".doc-overlay-field").first();
  await expect(marker).toBeVisible();
  await marker.scrollIntoViewIfNeeded();
  const box = await marker.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 40, box!.y + box!.height / 2 + 30, { steps: 8 });
  await page.mouse.up();

  const staleNotice = page.locator(".notice").filter({
    hasText: "Your entries changed after this preview.",
  });
  await expect(staleNotice).toBeVisible();
  await expect(downloadButton).toHaveCount(0);
  await page.getByRole("button", { name: "Preview completed PDF again" }).click();
  await expect(downloadButton).toBeVisible();
  await expect(staleNotice).toHaveCount(0);
});

test("builds an overlay-only preview when all form fields are unsupported", async ({ page }) => {
  const original = await signatureOnlyPdf();
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev3, "signature-only.pdf", original);
  await openStudio(page, DOCUMENT_NAMES.ev3);

  const unsupportedNotice = page.locator(".notice").filter({
    hasText: "Not all fields can be filled directly.",
  });
  await expect(unsupportedNotice).toBeVisible();
  await expect(unsupportedNotice).toContainText("signature_here (signature field)");
  await expect(page.getByRole("heading", { name: "Fill the original form fields" })).toHaveCount(0);

  await addTextOverlay(page, "Signature note", "Signed by overlay");
  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
  await expect(page.getByRole("button", { name: "Download completed PDF" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".doc-preview-pages .pdf-canvas-status")).toHaveCount(0);

  const download = await downloadWithButton(page, "Download completed PDF");
  expect(download.filename).toBe("completed-signature-only.pdf");
  const parsed = await PDFDocument.load(download.buffer);
  expect(parsed.getPageCount()).toBe(1);
  expect(await extractPdfText(download.buffer)).toContain("Signed by overlay");

  const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev3);
  expect(stored?.bytes.equals(original)).toBe(true);
});

test("shows an error when preview generation fails and keeps the studio usable", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const original = await openFillableStudio(page, "ev1", "fillable.pdf");
  const marker = "Preview failure value";
  const input = page.getByLabel("business_name", { exact: true });
  await input.fill(marker);
  await saveCurrentChanges(page);
  const dbBefore = await readDraftsDb(page);
  expect(dbBefore.drafts).toHaveLength(1);
  expect(dbBefore.drafts[0].ciphertextLatin1).not.toContain(marker);

  const buildError = "Test preview generation failure.";
  await setPdfSaveFailure(page, buildError);
  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();

  await expect(page.getByRole("alert").filter({ hasText: buildError })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.locator(".doc-preview-pages")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Download completed PDF" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Preview completed PDF", exact: true }),
  ).toBeEnabled();
  await expect(input).toHaveValue(marker);
  await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");

  const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
  expect(stored?.fileName).toBe("fillable.pdf");
  expect(stored?.bytes.equals(original)).toBe(true);
  const dbAfter = await readDraftsDb(page);
  expect(dbAfter.drafts).toEqual(dbBefore.drafts);
  const originalDownload = await downloadWithButton(page, "Download original (unchanged)");
  expect(originalDownload.filename).toBe("fillable.pdf");
  expect(originalDownload.buffer.equals(original)).toBe(true);

  await setPdfSaveFailure(page, null);
  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
  await expect(page.getByRole("button", { name: "Download completed PDF" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".doc-preview-pages .pdf-canvas-status")).toHaveCount(0);

  const completed = await downloadWithButton(page, "Download completed PDF");
  expect(completed.filename).toBe("completed-fillable.pdf");
  const parsed = await PDFDocument.load(completed.buffer);
  expect(parsed.getPageCount()).toBe(1);
  expect(parsed.getForm().getTextField("business_name").getText()).toBe(marker);
  expect((await storedDocumentInfo(page, EVIDENCE_IDS.ev1))?.bytes.equals(original)).toBe(true);
});

test("shows an error when flattening completed form fields fails and keeps the studio usable", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const original = await openFillableStudio(page, "ev1", "fillable.pdf");
  const marker = "Flatten failure value";
  const businessName = page.getByLabel("business_name", { exact: true });
  const contactEmail = page.getByLabel("contact_email", { exact: true });
  const sector = page.getByLabel("sector", { exact: true });
  await businessName.fill(marker);
  await sector.selectOption("Retail");
  await saveCurrentChanges(page);
  const dbBefore = await readDraftsDb(page);
  expect(dbBefore.drafts).toHaveLength(1);
  expect(dbBefore.drafts[0].ivLength).toBe(12);
  expect(dbBefore.drafts[0].ciphertextLatin1).not.toContain(marker);

  await setPdfFlattenFailure(page, true);
  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();

  const flattenError =
    "The preview could not show the filled form fields, so the download is blocked. Use a PDF reader to complete this form, or use overlay entries instead.";
  await expect(page.getByRole("alert").filter({ hasText: flattenError })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.locator(".doc-preview-pages")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Download completed PDF" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Preview completed PDF", exact: true }),
  ).toBeEnabled();
  await expect(businessName).toHaveValue(marker);
  await expect(sector).toHaveValue("Retail");
  await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");

  const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
  expect(stored?.fileName).toBe("fillable.pdf");
  expect(stored?.bytes.equals(original)).toBe(true);
  const dbAfter = await readDraftsDb(page);
  expect(dbAfter.drafts).toEqual(dbBefore.drafts);

  const afterError = "after-flatten@example.com";
  await contactEmail.fill(afterError);
  await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");
  await saveCurrentChanges(page);
  await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
  const dbAfterEdit = await readDraftsDb(page);
  expect(dbAfterEdit.drafts).toHaveLength(1);
  expect(dbAfterEdit.drafts[0].ciphertextLatin1).not.toContain(afterError);

  await setPdfFlattenFailure(page, false);
  await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
  await expect(page.getByRole("button", { name: "Download completed PDF" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".doc-preview-pages .pdf-canvas-status")).toHaveCount(0);

  const completed = await downloadWithButton(page, "Download completed PDF");
  expect(completed.filename).toBe("completed-fillable.pdf");
  const parsed = await PDFDocument.load(completed.buffer);
  expect(parsed.getPageCount()).toBe(1);
  expect(parsed.getForm().getTextField("business_name").getText()).toBe(marker);
  expect(parsed.getForm().getTextField("contact_email").getText()).toBe(afterError);
  expect((await storedDocumentInfo(page, EVIDENCE_IDS.ev1))?.bytes.equals(original)).toBe(true);
});
