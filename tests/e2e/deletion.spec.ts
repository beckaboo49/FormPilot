import { expect, test, type Locator, type Page } from "@playwright/test";
import { fillablePdf } from "./fixtures";
import {
  DOCUMENT_NAMES,
  EVIDENCE_IDS,
  evidenceRow,
  gotoAppSection,
  gotoEvidence,
  openApp,
  putStoredPdf,
  readDocumentsDb,
  readDraftsDb,
} from "./support";

const EVIDENCE_DELETE_ERROR =
  "Could not delete this evidence record because its saved PDF or draft data could not be removed from this browser. The record is still shown. Check browser storage access and try again.";
const REQUIREMENT_DELETE_ERROR =
  "Could not delete this requirement because its saved PDF or draft data could not be removed from this browser. The requirement and its evidence are still shown. Check browser storage access and try again.";
const REQUIREMENT_TITLE = "Keep a written health and safety policy";

async function saveDraftFor(page: Page, evidenceId: string): Promise<void> {
  await page.evaluate(async (id) => {
    const draftsUrl = "/src/lib/documents/drafts.ts";
    const drafts = await import(/* @vite-ignore */ draftsUrl);
    await drafts.saveDraft(id, {
      version: 1,
      fingerprint: "fp-delete-test",
      formValues: { business_name: { text: "Delete test value", checked: false, selected: "" } },
      overlayFields: [],
      ocrText: "",
      ocrSuggestionCount: 0,
      ocrDone: false,
    });
  }, evidenceId);
}

async function seedEvidenceFiles(
  page: Page,
  evidenceId: string,
  fileName: string,
): Promise<void> {
  await putStoredPdf(page, evidenceId, fileName, await fillablePdf());
  await saveDraftFor(page, evidenceId);
}

async function setDeleteFailure(
  page: Page,
  target: "documents" | "drafts" | null,
): Promise<void> {
  await page.evaluate((storeName) => {
    const scope = window as unknown as {
      __origIdbDelete?: typeof IDBObjectStore.prototype.delete;
      __deleteFailureTarget?: string | null;
    };
    if (!scope.__origIdbDelete) {
      const original = IDBObjectStore.prototype.delete;
      scope.__origIdbDelete = original;
      IDBObjectStore.prototype.delete = function (
        this: IDBObjectStore,
        ...args: Parameters<typeof original>
      ) {
        if (scope.__deleteFailureTarget && this.name === scope.__deleteFailureTarget) {
          throw new DOMException("Test delete failure", "UnknownError");
        }
        return original.apply(this, args);
      } as typeof IDBObjectStore.prototype.delete;
    }
    scope.__deleteFailureTarget = storeName;
  }, target);
}

async function confirmAndClick(page: Page, button: Locator): Promise<string> {
  const handled = new Promise<string>((resolve) => {
    page.once("dialog", async (dialog) => {
      const message = dialog.message();
      await dialog.accept();
      resolve(message);
    });
  });
  await button.click();
  return await handled;
}

function requirementRow(page: Page): Locator {
  return page.locator("tbody tr").filter({ hasText: REQUIREMENT_TITLE });
}

async function expectKeysPreserved(page: Page): Promise<void> {
  const drafts = await readDraftsDb(page);
  expect(drafts.keys).toHaveLength(1);
  expect(drafts.keys[0]).toMatchObject({
    id: "studio-draft-key",
    type: "secret",
    extractable: false,
    algorithm: { name: "AES-GCM", length: 256 },
  });
}

test.describe("record deletion", () => {
  test("deletes an evidence record with its document and draft, and keeps the key store", async ({
    page,
  }) => {
    await openApp(page);
    await seedEvidenceFiles(page, EVIDENCE_IDS.ev1, "policy.pdf");
    expect((await readDocumentsDb(page)).records.map((item) => item.evidenceId)).toEqual([
      EVIDENCE_IDS.ev1,
    ]);
    expect((await readDraftsDb(page)).drafts.map((item) => item.evidenceId)).toEqual([
      EVIDENCE_IDS.ev1,
    ]);
    await expectKeysPreserved(page);

    await gotoEvidence(page);
    const row = evidenceRow(page, DOCUMENT_NAMES.ev1);
    await expect(row).toBeVisible();
    expect(
      await confirmAndClick(
        page,
        row.getByRole("button", { name: "Delete", exact: true }),
      ),
    ).toBe("Delete this evidence record?");

    await expect(row).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    const documents = await readDocumentsDb(page);
    expect(documents.records).toEqual([]);
    expect(documents.pendingEvidenceIds).toEqual([]);
    const drafts = await readDraftsDb(page);
    expect(drafts.drafts).toEqual([]);
    await expectKeysPreserved(page);
  });

  test("keeps the evidence record visible when document deletion fails and retries safely", async ({
    page,
  }) => {
    await openApp(page);
    await seedEvidenceFiles(page, EVIDENCE_IDS.ev1, "policy.pdf");
    await gotoEvidence(page);
    const row = evidenceRow(page, DOCUMENT_NAMES.ev1);
    const deleteButton = row.getByRole("button", { name: "Delete", exact: true });

    await setDeleteFailure(page, "documents");
    await confirmAndClick(page, deleteButton);

    await expect(page.getByRole("alert").filter({ hasText: EVIDENCE_DELETE_ERROR })).toBeVisible();
    await expect(row).toBeVisible();
    expect((await readDocumentsDb(page)).records.map((item) => item.evidenceId)).toEqual([
      EVIDENCE_IDS.ev1,
    ]);
    expect((await readDraftsDb(page)).drafts).toEqual([]);
    await expectKeysPreserved(page);

    await setDeleteFailure(page, null);
    await confirmAndClick(page, deleteButton);

    await expect(row).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: EVIDENCE_DELETE_ERROR })).toHaveCount(0);
    const documents = await readDocumentsDb(page);
    expect(documents.records).toEqual([]);
    expect(documents.pendingEvidenceIds).toEqual([]);
    expect((await readDraftsDb(page)).drafts).toEqual([]);
    await expectKeysPreserved(page);
  });

  test("keeps the evidence record visible when draft deletion fails and retries safely", async ({
    page,
  }) => {
    await openApp(page);
    await seedEvidenceFiles(page, EVIDENCE_IDS.ev1, "policy.pdf");
    await gotoEvidence(page);
    const row = evidenceRow(page, DOCUMENT_NAMES.ev1);
    const deleteButton = row.getByRole("button", { name: "Delete", exact: true });

    await setDeleteFailure(page, "drafts");
    await confirmAndClick(page, deleteButton);

    await expect(page.getByRole("alert").filter({ hasText: EVIDENCE_DELETE_ERROR })).toBeVisible();
    await expect(row).toBeVisible();
    expect((await readDocumentsDb(page)).records).toEqual([]);
    expect((await readDraftsDb(page)).drafts.map((item) => item.evidenceId)).toEqual([
      EVIDENCE_IDS.ev1,
    ]);
    await expectKeysPreserved(page);

    await setDeleteFailure(page, null);
    await confirmAndClick(page, deleteButton);

    await expect(row).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: EVIDENCE_DELETE_ERROR })).toHaveCount(0);
    expect((await readDocumentsDb(page)).records).toEqual([]);
    expect((await readDraftsDb(page)).drafts).toEqual([]);
    await expectKeysPreserved(page);
  });

  test("deletes a requirement with its evidence, document and draft", async ({ page }) => {
    await openApp(page);
    await seedEvidenceFiles(page, EVIDENCE_IDS.ev1, "policy.pdf");
    await gotoAppSection(page, "Requirements");
    const row = requirementRow(page);
    await expect(row).toBeVisible();

    expect(
      await confirmAndClick(
        page,
        row.getByRole("button", { name: "Delete", exact: true }),
      ),
    ).toBe("Delete this requirement and its 1 evidence record?");

    await expect(row).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    const documents = await readDocumentsDb(page);
    expect(documents.records).toEqual([]);
    expect(documents.pendingEvidenceIds).toEqual([]);
    expect((await readDraftsDb(page)).drafts).toEqual([]);
    await expectKeysPreserved(page);

    await gotoEvidence(page);
    await expect(evidenceRow(page, DOCUMENT_NAMES.ev1)).toHaveCount(0);
  });

  test("keeps a requirement and its evidence visible on deletion failure and retries safely", async ({
    page,
  }) => {
    await openApp(page);
    await seedEvidenceFiles(page, EVIDENCE_IDS.ev1, "policy.pdf");
    await gotoAppSection(page, "Requirements");
    const row = requirementRow(page);
    const deleteButton = row.getByRole("button", { name: "Delete", exact: true });

    await setDeleteFailure(page, "drafts");
    await confirmAndClick(page, deleteButton);

    await expect(page.getByRole("alert").filter({ hasText: REQUIREMENT_DELETE_ERROR })).toBeVisible();
    await expect(row).toBeVisible();
    expect((await readDocumentsDb(page)).records).toEqual([]);
    expect((await readDraftsDb(page)).drafts.map((item) => item.evidenceId)).toEqual([
      EVIDENCE_IDS.ev1,
    ]);
    await expectKeysPreserved(page);

    await gotoEvidence(page);
    await expect(evidenceRow(page, DOCUMENT_NAMES.ev1)).toBeVisible();
    await gotoAppSection(page, "Requirements");
    await expect(row).toBeVisible();

    await setDeleteFailure(page, null);
    await confirmAndClick(page, deleteButton);

    await expect(row).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: REQUIREMENT_DELETE_ERROR })).toHaveCount(0);
    expect((await readDocumentsDb(page)).records).toEqual([]);
    expect((await readDraftsDb(page)).drafts).toEqual([]);
    await expectKeysPreserved(page);

    await gotoEvidence(page);
    await expect(evidenceRow(page, DOCUMENT_NAMES.ev1)).toHaveCount(0);
  });
});
