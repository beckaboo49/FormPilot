import { expect, test } from "@playwright/test";
import { fillablePdf } from "./fixtures";
import {
  DOCUMENT_NAMES,
  EVIDENCE_IDS,
  expectNoBeforeUnloadWarning,
  openApp,
  openStudio,
  putMalformedDraft,
  putStoredPdf,
  readDraftsDb,
  saveCurrentChanges,
} from "./support";

test("saves entries encrypted and restores them after a reload", async ({ page }) => {
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev1, "fillable.pdf", await fillablePdf());
  await openStudio(page, DOCUMENT_NAMES.ev1);
  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();

  const marker = "Saved business name 4082";
  await page.getByLabel("business_name", { exact: true }).fill(marker);
  await page.getByLabel("sector", { exact: true }).selectOption("Retail");
  await page.getByLabel("agree", { exact: true }).check();
  await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");
  await saveCurrentChanges(page);
  await expectNoBeforeUnloadWarning(page);

  const db = await readDraftsDb(page);
  expect(db.drafts).toHaveLength(1);
  expect(db.drafts[0].evidenceId).toBe(EVIDENCE_IDS.ev1);
  expect(db.drafts[0].ivLength).toBe(12);
  expect(db.drafts[0].ciphertextLatin1).not.toContain(marker);
  expect(db.drafts[0].ciphertextLatin1).not.toContain("business_name");
  expect(db.keys).toHaveLength(1);
  expect(db.keys[0]).toMatchObject({
    type: "secret",
    extractable: false,
    algorithm: { name: "AES-GCM", length: 256 },
  });
  const localStorageText = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
  expect(localStorageText).not.toContain(marker);

  await page.reload();
  await expect(page.locator("h1")).toHaveText("Compliance dashboard");
  await openStudio(page, DOCUMENT_NAMES.ev1);
  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
  await expect(page.getByLabel("business_name", { exact: true })).toHaveValue(marker);
  await expect(page.getByLabel("sector", { exact: true })).toHaveValue("Retail");
  await expect(page.getByLabel("agree", { exact: true })).toBeChecked();
  await expect(page.locator(".doc-save-bar")).toContainText("Changes saved");
  await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
  await expect(
    page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();
});

test("shows a notice for a malformed saved draft and recovers after a new save", async ({
  page,
}) => {
  const pdf = await fillablePdf();
  await openApp(page);
  const fingerprint = await putStoredPdf(page, EVIDENCE_IDS.ev3, "fillable.pdf", pdf);
  await putMalformedDraft(page, EVIDENCE_IDS.ev3, {
    version: 1,
    fingerprint,
    formValues: {},
    overlayFields: null,
    ocrText: "",
    ocrSuggestionCount: 0,
    ocrDone: false,
  });

  await openStudio(page, DOCUMENT_NAMES.ev3);
  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
  await expect(
    page.getByRole("alert").filter({
      hasText: "Saved changes for this PDF could not be loaded in this browser.",
    }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "The PDF tools could not load" })).toHaveCount(0);
  await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("");
  await expect(page.locator(".panel-meta").filter({ hasText: /^\d+ placed$/ })).toHaveText(
    "0 placed",
  );
  const saveButton = page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" });
  await expect(saveButton).toBeDisabled();

  await page.getByLabel("business_name", { exact: true }).fill("1. After malformed");
  await saveCurrentChanges(page);
  await expect(
    page.getByRole("alert").filter({
      hasText: "Saved changes for this PDF could not be loaded in this browser.",
    }),
  ).toHaveCount(0);
  await expectNoBeforeUnloadWarning(page);

  await page.reload();
  await expect(page.locator("h1")).toHaveText("Compliance dashboard");
  await openStudio(page, DOCUMENT_NAMES.ev3);
  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
  await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("1. After malformed");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
  await expect(page.locator(".doc-save-bar")).toContainText("Changes saved");
  await expect(saveButton).toBeDisabled();
});
