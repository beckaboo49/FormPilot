import { expect, test } from "@playwright/test";
import { blankScannedPdf, fillablePdf, scannedPdf, sha256 } from "./fixtures";
import {
  DOCUMENT_NAMES,
  EVIDENCE_IDS,
  addTextOverlay,
  expectNoBeforeUnloadWarning,
  openApp,
  openStudio,
  putStoredPdf,
  readDraftsDb,
  saveCurrentChanges,
  storedDocumentInfo,
} from "./support";
import { routeTesseractAssets } from "./tesseract-cache";

test.beforeEach(async ({ context }) => {
  await routeTesseractAssets(context);
});

test("runs OCR on a scanned PDF and restores the saved entries", async ({ page }) => {
  test.setTimeout(180_000);
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev2, "scanned.pdf", await scannedPdf(1));
  await openStudio(page, DOCUMENT_NAMES.ev2);

  const doneNotice = page.locator(".notice").filter({ hasText: /OCR finished and found/ });
  await expect(doneNotice).toBeVisible({ timeout: 120_000 });
  await expect(doneNotice).toContainText(/found [1-9]\d* possible field area/);
  await expect(page.locator(".doc-ocr-text pre")).toContainText("Business name");
  const rows = page.locator(".doc-field-row");
  const rowCount = await rows.count();
  expect(rowCount).toBeGreaterThan(0);
  await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");

  await rows.first().click();
  await page.getByLabel("Value to place on the page").fill("OCR overlay value");
  await saveCurrentChanges(page);
  const db = await readDraftsDb(page);
  expect(db.drafts).toHaveLength(1);
  expect(db.drafts[0].ciphertextLatin1).not.toContain("OCR overlay value");
  await expectNoBeforeUnloadWarning(page);

  await page.reload();
  await expect(page.locator("h1")).toHaveText("Compliance dashboard");
  await openStudio(page, DOCUMENT_NAMES.ev2);
  await expect(doneNotice).toBeVisible();
  await expect(page.locator(".notice").filter({ hasText: "OCR is reading the pages" })).toHaveCount(0);
  await expect(rows).toHaveCount(rowCount);
  await expect(rows.first()).toContainText("OCR overlay value");
  await expect(page.locator(".doc-ocr-text pre")).toContainText("Business name");
  await expect(page.locator(".doc-save-bar")).toContainText("Changes saved");
  await expect(
    page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();
  const draft = await page.evaluate(async () => {
    const draftsUrl = "/src/lib/documents/drafts.ts";
    const draftsModule = await import(/* @vite-ignore */ draftsUrl);
    return await draftsModule.loadDraft("ev-2");
  });
  expect(draft.ocrDone).toBe(true);
});

test("cancels OCR and keeps old results out when the user discards", async ({ page }) => {
  test.setTimeout(180_000);
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev4, "long-scan.pdf", await scannedPdf(4));
  await openStudio(page, DOCUMENT_NAMES.ev4);

  const runningNotice = page.locator(".notice").filter({ hasText: "OCR is reading the pages" });
  await expect(runningNotice).toBeVisible({ timeout: 30_000 });
  await addTextOverlay(page, "Manual entry", "Manual while OCR runs");
  await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");

  await page.getByRole("button", { name: "Replace PDF", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(runningNotice).toBeVisible();
  await dialog.getByRole("button", { name: "Discard changes" }).click();
  await expect(dialog).toHaveCount(0);

  const placedMeta = page.locator(".panel-meta").filter({ hasText: /^\d+ placed$/ });
  await expect(placedMeta).toHaveText("0 placed");
  await expect(page.locator(".doc-save-state")).toHaveCount(0);
  await expect(page.locator(".notice").filter({ hasText: "OCR is reading the pages" })).toHaveCount(0);
  await expect(page.locator(".notice").filter({ hasText: /OCR finished and found/ })).toHaveCount(0);
  await expect(page.locator(".notice").filter({ hasText: "OCR will look for text and possible field areas." })).toBeVisible();
  await expect(
    page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();

  await page.waitForTimeout(5000);
  await expect(placedMeta).toHaveText("0 placed");
  await expect(page.locator(".doc-field-row")).toHaveCount(0);
  await expect(page.locator(".doc-save-state")).toHaveCount(0);
  await expect(page.locator(".notice").filter({ hasText: /OCR finished and found/ })).toHaveCount(0);
  await expect(
    page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();
  expect((await readDraftsDb(page)).drafts).toHaveLength(0);
});

test("ignores OCR results from a replaced scanned PDF", async ({ page }) => {
  test.setTimeout(180_000);
  const replacement = await fillablePdf();
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev5, "long-scan.pdf", await scannedPdf(4));
  await openStudio(page, DOCUMENT_NAMES.ev5);

  await expect(
    page.locator(".notice").filter({ hasText: "OCR is reading the pages" }),
  ).toBeVisible({ timeout: 30_000 });
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Replace PDF", exact: true }).click();
  const chooser = await chooserPromise;
  page.once("dialog", (dialog) => void dialog.accept());
  await chooser.setFiles({
    name: "fillable-replacement.pdf",
    mimeType: "application/pdf",
    buffer: replacement,
  });

  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible({
    timeout: 20_000,
  });
  await page.waitForTimeout(5000);
  await expect(page.locator(".panel-meta").filter({ hasText: /^\d+ placed$/ })).toHaveText(
    "0 placed",
  );
  await expect(page.locator(".doc-field-row")).toHaveCount(0);
  await expect(page.locator(".doc-ocr-text")).toHaveCount(0);
  await expect(page.locator(".notice").filter({ hasText: /OCR finished and found/ })).toHaveCount(0);
  await expect(page.locator(".notice").filter({ hasText: "OCR is reading the pages" })).toHaveCount(0);
  await expect(
    page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();
  await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("");

  const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev5);
  expect(stored?.fileName).toBe("fillable-replacement.pdf");
  expect(stored?.bytes.equals(replacement)).toBe(true);
  expect(stored?.fingerprint).toBe(sha256(replacement));
});

test("handles an OCR run that finds no field areas", async ({ page }) => {
  test.setTimeout(180_000);
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev2, "blank-scan.pdf", await blankScannedPdf());
  await openStudio(page, DOCUMENT_NAMES.ev2);

  const emptyNotice = page.locator(".notice").filter({ hasText: "found 0 possible field areas" });
  await expect(emptyNotice).toBeVisible({ timeout: 120_000 });
  await expect(emptyNotice).toContainText(
    "OCR did not find clear blanks or boxes, so add fields manually.",
  );
  await expect(page.locator(".panel-meta").filter({ hasText: /^\d+ placed$/ })).toHaveText(
    "0 placed",
  );
  await expect(page.locator(".doc-field-row")).toHaveCount(0);
  await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");
  const saveButton = page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" });
  await expect(saveButton).toBeEnabled();

  await saveCurrentChanges(page);
  const saved = await page.evaluate(async () => {
    const draftsUrl = "/src/lib/documents/drafts.ts";
    const draftsModule = await import(/* @vite-ignore */ draftsUrl);
    return await draftsModule.loadDraft("ev-2");
  });
  expect(saved.ocrDone).toBe(true);
  expect(saved.ocrSuggestionCount).toBe(0);
  expect(saved.overlayFields).toEqual([]);
  await expectNoBeforeUnloadWarning(page);

  await page.reload();
  await expect(page.locator("h1")).toHaveText("Compliance dashboard");
  await openStudio(page, DOCUMENT_NAMES.ev2);
  await expect(emptyNotice).toBeVisible();
  await expect(page.locator(".notice").filter({ hasText: "OCR is reading the pages" })).toHaveCount(0);
  await expect(page.locator(".panel-meta").filter({ hasText: /^\d+ placed$/ })).toHaveText(
    "0 placed",
  );
  await expect(page.locator(".doc-save-bar")).toContainText("Changes saved");
  await expect(saveButton).toBeDisabled();
  await page.waitForTimeout(600);
  await expect(page.locator(".notice").filter({ hasText: "OCR is reading the pages" })).toHaveCount(0);
  await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
});
