import { expect, test, type Page } from "@playwright/test";
import { fillablePdf } from "./fixtures";
import {
  DOCUMENT_NAMES,
  EVIDENCE_IDS,
  dispatchBeforeUnload,
  evidenceRow,
  expectNoBeforeUnloadWarning,
  gotoAppSection,
  gotoEvidence,
  openApp,
  openStudio,
  putStoredPdf,
  readDraftsDb,
  saveCurrentChanges,
  storedDocumentInfo,
} from "./support";

async function openFillableStudio(
  page: Page,
  key: keyof typeof EVIDENCE_IDS,
  fileName = "fillable.pdf",
): Promise<void> {
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS[key], fileName, await fillablePdf());
  await openStudio(page, DOCUMENT_NAMES[key]);
  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
}

async function triggerBeforeUnloadReload(
  page: Page,
  action: "accept" | "dismiss",
): Promise<void> {
  const dialogPromise = page.waitForEvent("dialog");
  await page.evaluate(() => {
    window.setTimeout(() => window.location.reload(), 0);
  });
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe("beforeunload");
  if (action === "accept") await dialog.accept();
  else await dialog.dismiss();
}

async function setDraftPutFailure(page: Page, fail: boolean): Promise<void> {
  await page.evaluate((shouldFail) => {
    const scope = window as unknown as {
      __origDraftPut?: typeof IDBObjectStore.prototype.put;
      __failDraftPut?: boolean;
    };
    if (!scope.__origDraftPut) {
      const original = IDBObjectStore.prototype.put;
      scope.__origDraftPut = original;
      IDBObjectStore.prototype.put = function (
        this: IDBObjectStore,
        ...args: Parameters<typeof original>
      ) {
        if (scope.__failDraftPut && this.name === "drafts") {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        return original.apply(this, args);
      } as typeof IDBObjectStore.prototype.put;
    }
    scope.__failDraftPut = shouldFail;
  }, fail);
}

test.describe("unsaved changes and navigation guards", () => {
  test("Back dialog Cancel and Escape keep the user in the studio", async ({ page }) => {
    await openFillableStudio(page, "ev1");
    const input = page.getByLabel("business_name", { exact: true });
    await input.fill("Unsaved business name");
    await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");

    await page.getByRole("button", { name: "Back to evidence" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("heading", { name: "You have unsaved changes" })).toBeVisible();
    await expect(dialog).toContainText(
      "Save your form entries, placed entries and OCR results before you leave this PDF?",
    );
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Back to evidence" })).toBeVisible();
    await expect(input).toHaveValue("Unsaved business name");
    await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");

    await page.getByRole("button", { name: "Back to evidence" }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(input).toHaveValue("Unsaved business name");
    await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");
    expect((await readDraftsDb(page)).drafts).toHaveLength(0);
  });

  test("Back dialog Save stores the draft and returns to evidence", async ({ page }) => {
    await openFillableStudio(page, "ev1");
    await page.getByLabel("business_name", { exact: true }).fill("Saved from dialog");

    await page.getByRole("button", { name: "Back to evidence" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(page.locator("h1")).toHaveText("Evidence");
    await expect(evidenceRow(page, DOCUMENT_NAMES.ev1)).toContainText("PDF attached");

    const db = await readDraftsDb(page);
    expect(db.drafts).toHaveLength(1);
    expect(db.drafts[0].ciphertextLatin1).not.toContain("Saved from dialog");

    await evidenceRow(page, DOCUMENT_NAMES.ev1).getByRole("button", { name: "Open PDF" }).click();
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("Saved from dialog");
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    await expect(
      page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" }),
    ).toBeDisabled();
  });

  test("Back dialog Discard drops changes and returns to evidence", async ({ page }) => {
    await openFillableStudio(page, "ev1");
    await page.getByLabel("business_name", { exact: true }).fill("Discard this value");

    await page.getByRole("button", { name: "Back to evidence" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Discard changes" }).click();
    await expect(page.locator("h1")).toHaveText("Evidence");
    await expect(dialog).toHaveCount(0);

    await evidenceRow(page, DOCUMENT_NAMES.ev1).getByRole("button", { name: "Open PDF" }).click();
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("");
    await expect(page.locator(".doc-save-state")).toHaveCount(0);
    await expect(
      page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" }),
    ).toBeDisabled();
    expect((await readDraftsDb(page)).drafts).toHaveLength(0);
  });

  test("sidebar navigation is guarded and Discard reverts the editor", async ({ page }) => {
    await openFillableStudio(page, "ev1");
    const input = page.getByLabel("business_name", { exact: true });
    await input.fill("Sidebar unsaved value");
    const dialog = page.getByRole("dialog");

    await gotoAppSection(page, "Requirements");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Back to evidence" })).toBeVisible();
    await expect(input).toHaveValue("Sidebar unsaved value");

    await gotoAppSection(page, "Report");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Discard changes" }).click();
    await expect(page.locator("h1")).toHaveText("Compliance report");

    await gotoEvidence(page);
    await evidenceRow(page, DOCUMENT_NAMES.ev1).getByRole("button", { name: "Open PDF" }).click();
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(input).toHaveValue("");
    await expect(page.locator(".doc-save-state")).toHaveCount(0);
    expect((await readDraftsDb(page)).drafts).toHaveLength(0);
  });

  test("shows a header save failure and lets the user retry", async ({ page }) => {
    await openFillableStudio(page, "ev1");
    await page.getByLabel("business_name", { exact: true }).fill("Retry business name");
    await setDraftPutFailure(page, true);

    const saveButton = page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" });
    await saveButton.click();
    await expect(page.getByRole("alert").filter({ hasText: "Quota exceeded" })).toBeVisible();
    await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");
    await expect(saveButton).toBeEnabled();
    expect((await readDraftsDb(page)).drafts).toHaveLength(0);

    await setDraftPutFailure(page, false);
    await saveCurrentChanges(page);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    const db = await readDraftsDb(page);
    expect(db.drafts).toHaveLength(1);
    const loaded = await page.evaluate(async () => {
      const draftsUrl = "/src/lib/documents/drafts.ts";
      const draftsModule = await import(/* @vite-ignore */ draftsUrl);
      return await draftsModule.loadDraft("ev-1");
    });
    expect(loaded.formValues.business_name.text).toBe("Retry business name");
  });

  test("keeps the leave dialog open when saving fails and retries", async ({ page }) => {
    await openFillableStudio(page, "ev1");
    await page.getByLabel("business_name", { exact: true }).fill("Dialog retry value");
    await setDraftPutFailure(page, true);

    await page.getByRole("button", { name: "Back to evidence" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: "Quota exceeded" })).toBeVisible();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Save changes" })).toBeEnabled();
    await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");

    await setDraftPutFailure(page, false);
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(page.locator("h1")).toHaveText("Evidence");
    await evidenceRow(page, DOCUMENT_NAMES.ev1).getByRole("button", { name: "Open PDF" }).click();
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("Dialog retry value");
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
  });

  test("beforeunload warns while dirty and reload restores only the saved draft", async ({
    page,
  }) => {
    await openFillableStudio(page, "ev1");
    const input = page.getByLabel("business_name", { exact: true });
    await input.fill("Saved value");
    await saveCurrentChanges(page);
    await expectNoBeforeUnloadWarning(page);

    await input.fill("Unsaved edit");
    const beforeUnload = await dispatchBeforeUnload(page);
    expect(beforeUnload.defaultPrevented).toBe(true);

    await triggerBeforeUnloadReload(page, "dismiss");
    await page.waitForTimeout(400);
    await expect(page.getByRole("button", { name: "Back to evidence" })).toBeVisible();
    await expect(input).toHaveValue("Unsaved edit");
    await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");

    await triggerBeforeUnloadReload(page, "accept");
    await expect(page.locator("h1")).toHaveText("Compliance dashboard");
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(input).toHaveValue("Saved value");
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    await expectNoBeforeUnloadWarning(page);
    await expect(
      page.locator(".doc-save-bar").getByRole("button", { name: "Save changes" }),
    ).toBeDisabled();
  });

  test("guards Replace PDF and Remove PDF with dialogs and native confirms", async ({
    page,
  }) => {
    await openFillableStudio(page, "ev1", "fillable.pdf");
    const input = page.getByLabel("business_name", { exact: true });
    await input.fill("Dirty before replace");
    const dialog = page.getByRole("dialog");
    const replaceButton = page.getByRole("button", { name: "Replace PDF", exact: true });

    await replaceButton.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Back to evidence" })).toBeVisible();
    await expect(input).toHaveValue("Dirty before replace");

    await replaceButton.click();
    await expect(dialog).toBeVisible();
    const saveChooserPromise = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await saveChooserPromise;
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    expect((await readDraftsDb(page)).drafts).toHaveLength(1);

    await input.fill("Dirty again");
    await replaceButton.click();
    await expect(dialog).toBeVisible();
    const discardChooserPromise = page.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "Discard changes" }).click();
    await discardChooserPromise;
    await expect(dialog).toHaveCount(0);
    await expect(input).toHaveValue("Dirty before replace");
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");

    async function removeAndHandleConfirm(action: "accept" | "dismiss"): Promise<string> {
      const handled = new Promise<string>((resolve) => {
        page.once("dialog", async (nativeDialog) => {
          const type = nativeDialog.type();
          if (action === "accept") await nativeDialog.accept();
          else await nativeDialog.dismiss();
          resolve(type);
        });
      });
      await page.getByRole("button", { name: "Remove PDF", exact: true }).click();
      return await handled;
    }

    expect(await removeAndHandleConfirm("dismiss")).toBe("confirm");
    await expect(page.getByRole("button", { name: "Download original (unchanged)" })).toBeVisible();
    expect(await storedDocumentInfo(page, EVIDENCE_IDS.ev1)).not.toBeNull();

    expect(await removeAndHandleConfirm("accept")).toBe("confirm");
    await expect(page.getByText("No PDF is attached to this evidence record yet.")).toBeVisible();
    expect(await storedDocumentInfo(page, EVIDENCE_IDS.ev1)).toBeNull();
    expect((await readDraftsDb(page)).drafts).toHaveLength(0);
  });
});
