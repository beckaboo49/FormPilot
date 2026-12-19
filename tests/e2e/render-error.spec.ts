import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { fillablePdf } from "./fixtures";
import {
  DOCUMENT_NAMES,
  EVIDENCE_IDS,
  downloadBuffer,
  findViteDepUrl,
  openApp,
  openStudio,
  putStoredPdf,
  readDraftsDb,
  saveCurrentChanges,
  storedDocumentInfo,
} from "./support";

interface LoadedDraft {
  fingerprint: string;
  formValues: Record<string, { text: string; checked: boolean; selected: string }>;
  overlayFields: unknown[];
}

async function loadDraft(page: Page, evidenceId: string): Promise<LoadedDraft | null> {
  return await page.evaluate(async (id) => {
    const draftsUrl = "/src/lib/documents/drafts.ts";
    const drafts = await import(/* @vite-ignore */ draftsUrl);
    return await drafts.loadDraft(id);
  }, evidenceId);
}

// Patch the PDF page render method so one selected page rejects. Other pages
// still render, and the patch is gone after a page reload.
async function failPageRender(
  page: Page,
  probePdf: Buffer,
  failPage: number,
  message: string,
): Promise<void> {
  const base64 = probePdf.toString("base64");
  await page.evaluate(
    async ({ base64, failPage, message }) => {
      const scope = window as unknown as {
        __failRenderPage?: number;
        __failRenderMessage?: string;
      };
      const pdfjsUrl = "/src/lib/documents/pdfjs.ts";
      const pdfjs = (await import(/* @vite-ignore */ pdfjsUrl)) as {
        openPdf: (bytes: Uint8Array) => Promise<{
          getPage: (pageNumber: number) => Promise<object>;
          destroy: () => Promise<void>;
        }>;
      };
      const raw = atob(base64);
      const data = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index += 1) data[index] = raw.charCodeAt(index);
      const probe = await pdfjs.openPdf(data);
      const probePage = await probe.getPage(1);
      type PageProxy = {
        pageNumber: number;
        render: (this: PageProxy, params: unknown) => unknown;
        __origRender?: (this: PageProxy, params: unknown) => unknown;
      };
      const proto = Object.getPrototypeOf(probePage) as PageProxy;
      const original = proto.__origRender ?? proto.render;
      proto.__origRender = original;
      scope.__failRenderPage = failPage;
      scope.__failRenderMessage = message;
      proto.render = function (this: PageProxy, params: unknown) {
        if (this.pageNumber === scope.__failRenderPage) {
          return {
            promise: Promise.reject(new Error(scope.__failRenderMessage ?? "Render failed")),
          };
        }
        return original.call(this, params);
      };
      await probe.destroy();
    },
    { base64, failPage, message },
  );
}

// Make the next PDF loading task reject when its promise is read. Clear the
// failure message to let later loads succeed. A page reload removes the patch.
async function failPdfOpen(page: Page, probePdf: Buffer, message: string): Promise<void> {
  const base64 = probePdf.toString("base64");
  const depUrl = await findViteDepUrl(page, "pdfjs-dist");
  await page.evaluate(
    async ({ depUrl, base64, message }) => {
      const dep = (await import(/* @vite-ignore */ depUrl)) as {
        getDocument: (src: { data: Uint8Array }) => {
          promise: Promise<{ destroy: () => Promise<void> }>;
        };
      };
      const raw = atob(base64);
      const data = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index += 1) data[index] = raw.charCodeAt(index);
      const probeTask = dep.getDocument({ data });
      const probeDoc = await probeTask.promise;
      await probeDoc.destroy();
      type TaskProto = {
        __origPromiseGet?: (this: unknown) => Promise<unknown>;
      };
      const taskProto = Object.getPrototypeOf(probeTask) as TaskProto;
      const descriptor = Object.getOwnPropertyDescriptor(taskProto, "promise");
      if (!descriptor?.get) throw new Error("Could not find the PDF loading promise");
      const originalGet = taskProto.__origPromiseGet ?? descriptor.get;
      taskProto.__origPromiseGet = originalGet;
      const scope = window as unknown as { __failOpenPdfMessage?: string };
      Object.defineProperty(taskProto, "promise", {
        configurable: true,
        enumerable: descriptor.enumerable,
        get(this: unknown) {
          if (scope.__failOpenPdfMessage) {
            return Promise.reject(new Error(scope.__failOpenPdfMessage));
          }
          return originalGet.call(this);
        },
      });
      scope.__failOpenPdfMessage = message;
    },
    { depUrl, base64, message },
  );
}

async function clearPdfOpenFailure(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __failOpenPdfMessage?: string }).__failOpenPdfMessage = undefined;
  });
}

// Make getPage reject for one page number. Other pages still load, and the
// patch is gone after a page reload.
async function failGetPage(
  page: Page,
  probePdf: Buffer,
  failPageNumber: number,
  message: string,
): Promise<void> {
  const base64 = probePdf.toString("base64");
  await page.evaluate(
    async ({ base64, failPageNumber, message }) => {
      const pdfjsUrl = "/src/lib/documents/pdfjs.ts";
      const pdfjs = (await import(/* @vite-ignore */ pdfjsUrl)) as {
        openPdf: (bytes: Uint8Array) => Promise<{
          getPage: (pageNumber: number) => Promise<object>;
          destroy: () => Promise<void>;
        }>;
      };
      const raw = atob(base64);
      const data = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index += 1) data[index] = raw.charCodeAt(index);
      const probe = await pdfjs.openPdf(data);
      type DocProto = {
        getPage: (this: unknown, pageNumber: number) => Promise<unknown>;
        __origGetPage?: (this: unknown, pageNumber: number) => Promise<unknown>;
      };
      const docProto = Object.getPrototypeOf(probe) as DocProto;
      const originalGetPage = docProto.__origGetPage ?? docProto.getPage;
      docProto.__origGetPage = originalGetPage;
      const scope = window as unknown as {
        __failGetPageNumber?: number;
        __failGetPageMessage?: string;
      };
      scope.__failGetPageNumber = failPageNumber;
      scope.__failGetPageMessage = message;
      docProto.getPage = function (this: unknown, pageNumber: number) {
        if (pageNumber === scope.__failGetPageNumber) {
          return Promise.reject(new Error(scope.__failGetPageMessage ?? "getPage failed"));
        }
        return originalGetPage.call(this, pageNumber);
      };
      await probe.destroy();
    },
    { base64, failPageNumber, message },
  );
}

// Make canvas 2D contexts unavailable. Other context types still work, and the
// patch is gone after a page reload.
async function denyCanvas2dContext(page: Page): Promise<void> {
  await page.evaluate(() => {
    const scope = window as unknown as {
      __origCanvasGetContext?: typeof HTMLCanvasElement.prototype.getContext;
    };
    if (scope.__origCanvasGetContext) return;
    const original = HTMLCanvasElement.prototype.getContext;
    scope.__origCanvasGetContext = original;
    HTMLCanvasElement.prototype.getContext = function (
      this: HTMLCanvasElement,
      contextId: string,
      ...args: unknown[]
    ) {
      if (contextId === "2d") return null;
      return original.apply(this, [contextId, ...args] as Parameters<typeof original>);
    } as typeof HTMLCanvasElement.prototype.getContext;
  });
}

// The generated PDF stays in memory. Each test runs in a fresh browser context,
// and this cleanup also removes stored data from the page storage.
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

test.describe("PDF page render errors", () => {
  test("shows the page number and error, keeps the studio usable, and recovers", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const original = await fillablePdf(2);
    const renderError = "Test render failure on page 2.";
    await openApp(page);
    const fingerprint = await putStoredPdf(page, EVIDENCE_IDS.ev1, "two-page.pdf", original);
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);

    await page.getByLabel("business_name", { exact: true }).fill("Saved name 123");
    await page.getByLabel("sector", { exact: true }).selectOption("Retail");
    await saveCurrentChanges(page);
    expect((await readDraftsDb(page)).drafts).toHaveLength(1);

    await failPageRender(page, await fillablePdf(), 2, renderError);

    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 2 of 2");
    const pageError = page.locator(".pdf-canvas-error");
    await expect(pageError).toHaveCount(1);
    await expect(pageError).toHaveText(`Page 2 could not be shown. ${renderError}`);
    await expect(page.locator(".pdf-canvas-status").filter({ hasText: "Loading page 2" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("alert")).toHaveCount(0);

    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("Saved name 123");
    await expect(page.getByLabel("sector", { exact: true })).toHaveValue("Retail");
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");

    const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(stored?.fileName).toBe("two-page.pdf");
    expect(stored?.fingerprint).toBe(fingerprint);
    expect(stored?.bytes.equals(original)).toBe(true);
    const draftAfterError = await loadDraft(page, EVIDENCE_IDS.ev1);
    expect(draftAfterError?.fingerprint).toBe(fingerprint);
    expect(draftAfterError?.formValues.business_name.text).toBe("Saved name 123");
    expect(draftAfterError?.formValues.sector.selected).toBe("Retail");

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download original (unchanged)", exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("two-page.pdf");
    expect((await downloadBuffer(download)).equals(original)).toBe(true);

    await page.getByLabel("contact_email", { exact: true }).fill("after-error@example.com");
    await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");
    await saveCurrentChanges(page);
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    const savedDraft = await loadDraft(page, EVIDENCE_IDS.ev1);
    expect(savedDraft?.formValues.business_name.text).toBe("Saved name 123");
    expect(savedDraft?.formValues.contact_email.text).toBe("after-error@example.com");
    expect(savedDraft?.formValues.sector.selected).toBe("Retail");
    expect((await readDraftsDb(page)).drafts).toHaveLength(1);

    await page.getByRole("button", { name: "Previous page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-error")).toHaveCount(0);
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await expect(page.locator('canvas[aria-label="Original page 1"]')).toBeVisible();

    await page.reload();
    await expect(page.locator("h1")).toHaveText("Compliance dashboard");
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("Saved name 123");
    await expect(page.getByLabel("contact_email", { exact: true })).toHaveValue(
      "after-error@example.com",
    );
    await expect(page.getByLabel("sector", { exact: true })).toHaveValue("Retail");

    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 2 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await expect(page.locator(".pdf-canvas-error")).toHaveCount(0);
    const page2Canvas = page.locator('canvas[aria-label="Original page 2"]');
    await expect(page2Canvas).toBeVisible();
    await expect
      .poll(async () => await page2Canvas.evaluate((node) => (node as HTMLCanvasElement).width))
      .toBeGreaterThan(0);
  });

  test("shows a render error in the completed-copy preview and keeps it usable", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const original = await fillablePdf(2);
    const renderError = "Preview render failure on page 2.";
    await openApp(page);
    const fingerprint = await putStoredPdf(page, EVIDENCE_IDS.ev1, "two-page.pdf", original);
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await page.getByLabel("business_name", { exact: true }).fill("Preview value 456");
    await saveCurrentChanges(page);

    await failPageRender(page, await fillablePdf(), 2, renderError);

    await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
    const downloadButton = page.getByRole("button", { name: "Download completed PDF" });
    await expect(downloadButton).toBeVisible();
    const previewPages = page.locator(".doc-preview-pages .doc-preview-page");
    await expect(previewPages).toHaveCount(2);
    const previewError = previewPages.nth(1).locator(".pdf-canvas-error");
    await expect(previewError).toHaveCount(1);
    await expect(previewError).toHaveText(`Page 2 could not be shown. ${renderError}`);
    await expect(previewPages.nth(0).locator(".pdf-canvas-status")).toHaveCount(0);
    await expect(
      previewPages.nth(0).locator('canvas[aria-label="Completed copy, page 1"]'),
    ).toBeVisible();
    await expect(
      page.locator(".doc-preview-pages .pdf-canvas-status").filter({ hasText: "Loading" }),
    ).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);

    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("Preview value 456");
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(stored?.fingerprint).toBe(fingerprint);
    expect(stored?.bytes.equals(original)).toBe(true);
    const draft = await loadDraft(page, EVIDENCE_IDS.ev1);
    expect(draft?.formValues.business_name.text).toBe("Preview value 456");

    const [download] = await Promise.all([page.waitForEvent("download"), downloadButton.click()]);
    expect(download.suggestedFilename()).toBe("completed-two-page.pdf");
    const completed = await downloadBuffer(download);
    expect(completed.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const parsed = await PDFDocument.load(completed);
    expect(parsed.getPageCount()).toBe(2);
    expect(parsed.getForm().getTextField("business_name").getText()).toBe("Preview value 456");

    await page.reload();
    await expect(page.locator("h1")).toHaveText("Compliance dashboard");
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await page.getByRole("button", { name: "Preview completed PDF", exact: true }).click();
    await expect(downloadButton).toBeVisible();
    await expect(previewPages).toHaveCount(2);
    await expect(page.locator(".doc-preview-pages .pdf-canvas-status")).toHaveCount(0);
    await expect(page.locator(".doc-preview-pages .pdf-canvas-error")).toHaveCount(0);
    const previewPage2Canvas = previewPages.nth(1).locator('canvas[aria-label="Completed copy, page 2"]');
    await expect(previewPage2Canvas).toBeVisible();
    await expect
      .poll(async () =>
        await previewPage2Canvas.evaluate((node) => (node as HTMLCanvasElement).width),
      )
      .toBeGreaterThan(0);
  });

  test("shows an error when the browser cannot get a 2D canvas context", async ({ page }) => {
    test.setTimeout(120_000);
    const original = await fillablePdf(2);
    const expected = "Page 2 could not be shown. This browser cannot draw PDF pages.";
    await openApp(page);
    const fingerprint = await putStoredPdf(page, EVIDENCE_IDS.ev1, "two-page.pdf", original);
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await page.getByLabel("business_name", { exact: true }).fill("Canvas failure value");
    await saveCurrentChanges(page);

    await denyCanvas2dContext(page);

    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 2 of 2");
    const pageError = page.locator(".pdf-canvas-error");
    await expect(pageError).toHaveCount(1);
    await expect(pageError).toHaveText(expected);
    await expect(page.locator(".pdf-canvas-status").filter({ hasText: "Loading page 2" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("alert")).toHaveCount(0);

    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("Canvas failure value");
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(stored?.fingerprint).toBe(fingerprint);
    expect(stored?.bytes.equals(original)).toBe(true);
    const draft = await loadDraft(page, EVIDENCE_IDS.ev1);
    expect(draft?.formValues.business_name.text).toBe("Canvas failure value");
    expect((await readDraftsDb(page)).drafts).toHaveLength(1);

    await page.getByLabel("contact_email", { exact: true }).fill("canvas-error@example.com");
    await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");
    await saveCurrentChanges(page);
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    const savedDraft = await loadDraft(page, EVIDENCE_IDS.ev1);
    expect(savedDraft?.formValues.business_name.text).toBe("Canvas failure value");
    expect(savedDraft?.formValues.contact_email.text).toBe("canvas-error@example.com");
    expect((await readDraftsDb(page)).drafts).toHaveLength(1);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download original (unchanged)", exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("two-page.pdf");
    expect((await downloadBuffer(download)).equals(original)).toBe(true);

    await page.reload();
    await expect(page.locator("h1")).toHaveText("Compliance dashboard");
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue("Canvas failure value");
    await expect(page.getByLabel("contact_email", { exact: true })).toHaveValue(
      "canvas-error@example.com",
    );

    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 2 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await expect(page.locator(".pdf-canvas-error")).toHaveCount(0);
    const page2Canvas = page.locator('canvas[aria-label="Original page 2"]');
    await expect(page2Canvas).toBeVisible();
    await expect
      .poll(async () => await page2Canvas.evaluate((node) => (node as HTMLCanvasElement).width))
      .toBeGreaterThan(0);
  });

  test("shows an error when opening the PDF for a page fails", async ({ page }) => {
    test.setTimeout(120_000);
    const original = await fillablePdf(2);
    const openError = "Test openPdf failure on page 2.";
    const marker = "Open PDF failure value";
    await openApp(page);
    const fingerprint = await putStoredPdf(page, EVIDENCE_IDS.ev1, "two-page.pdf", original);
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await page.getByLabel("business_name", { exact: true }).fill(marker);
    await page.getByLabel("sector", { exact: true }).selectOption("Retail");
    await saveCurrentChanges(page);
    const dbBefore = await readDraftsDb(page);
    expect(dbBefore.drafts).toHaveLength(1);
    expect(dbBefore.drafts[0].ivLength).toBe(12);
    expect(dbBefore.drafts[0].ciphertextLatin1).not.toContain(marker);

    await failPdfOpen(page, await fillablePdf(), openError);

    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 2 of 2");
    const pageError = page.locator(".pdf-canvas-error");
    await expect(pageError).toHaveCount(1);
    await expect(pageError).toHaveText(`Page 2 could not be shown. ${openError}`);
    await expect(page.locator(".pdf-canvas-status").filter({ hasText: "Loading page 2" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("alert")).toHaveCount(0);

    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue(marker);
    await expect(page.getByLabel("sector", { exact: true })).toHaveValue("Retail");
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(stored?.fileName).toBe("two-page.pdf");
    expect(stored?.fingerprint).toBe(fingerprint);
    expect(stored?.bytes.equals(original)).toBe(true);
    const dbAfter = await readDraftsDb(page);
    expect(dbAfter.drafts).toEqual(dbBefore.drafts);
    const draft = await loadDraft(page, EVIDENCE_IDS.ev1);
    expect(draft?.fingerprint).toBe(fingerprint);
    expect(draft?.formValues.business_name.text).toBe(marker);
    expect(draft?.formValues.sector.selected).toBe("Retail");

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download original (unchanged)", exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("two-page.pdf");
    expect((await downloadBuffer(download)).equals(original)).toBe(true);

    await page.getByLabel("contact_email", { exact: true }).fill("open-error@example.com");
    await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");
    await saveCurrentChanges(page);
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    const savedDraft = await loadDraft(page, EVIDENCE_IDS.ev1);
    expect(savedDraft?.formValues.business_name.text).toBe(marker);
    expect(savedDraft?.formValues.contact_email.text).toBe("open-error@example.com");

    await clearPdfOpenFailure(page);
    await page.getByRole("button", { name: "Previous page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-error")).toHaveCount(0);
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    const page1Canvas = page.locator('canvas[aria-label="Original page 1"]');
    await expect(page1Canvas).toBeVisible();
    await expect
      .poll(async () => await page1Canvas.evaluate((node) => (node as HTMLCanvasElement).width))
      .toBeGreaterThan(0);

    await page.reload();
    await expect(page.locator("h1")).toHaveText("Compliance dashboard");
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue(marker);
    await expect(page.getByLabel("contact_email", { exact: true })).toHaveValue(
      "open-error@example.com",
    );
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 2 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await expect(page.locator(".pdf-canvas-error")).toHaveCount(0);
    const page2Canvas = page.locator('canvas[aria-label="Original page 2"]');
    await expect(page2Canvas).toBeVisible();
    await expect
      .poll(async () => await page2Canvas.evaluate((node) => (node as HTMLCanvasElement).width))
      .toBeGreaterThan(0);
  });

  test("shows an error when loading a page fails", async ({ page }) => {
    test.setTimeout(120_000);
    const original = await fillablePdf(2);
    const getPageError = "Test getPage failure on page 2.";
    const marker = "Get page failure value";
    await openApp(page);
    const fingerprint = await putStoredPdf(page, EVIDENCE_IDS.ev1, "two-page.pdf", original);
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await page.getByLabel("business_name", { exact: true }).fill(marker);
    await page.getByLabel("sector", { exact: true }).selectOption("Retail");
    await saveCurrentChanges(page);
    const dbBefore = await readDraftsDb(page);
    expect(dbBefore.drafts).toHaveLength(1);
    expect(dbBefore.drafts[0].ivLength).toBe(12);
    expect(dbBefore.drafts[0].ciphertextLatin1).not.toContain(marker);

    await failGetPage(page, await fillablePdf(), 2, getPageError);

    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 2 of 2");
    const pageError = page.locator(".pdf-canvas-error");
    await expect(pageError).toHaveCount(1);
    await expect(pageError).toHaveText(`Page 2 could not be shown. ${getPageError}`);
    await expect(page.locator(".pdf-canvas-status").filter({ hasText: "Loading page 2" })).toHaveCount(
      0,
    );
    await expect(page.getByRole("alert")).toHaveCount(0);

    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue(marker);
    await expect(page.getByLabel("sector", { exact: true })).toHaveValue("Retail");
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
    expect(stored?.fileName).toBe("two-page.pdf");
    expect(stored?.fingerprint).toBe(fingerprint);
    expect(stored?.bytes.equals(original)).toBe(true);
    const dbAfter = await readDraftsDb(page);
    expect(dbAfter.drafts).toEqual(dbBefore.drafts);
    const draft = await loadDraft(page, EVIDENCE_IDS.ev1);
    expect(draft?.fingerprint).toBe(fingerprint);
    expect(draft?.formValues.business_name.text).toBe(marker);
    expect(draft?.formValues.sector.selected).toBe("Retail");

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download original (unchanged)", exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("two-page.pdf");
    expect((await downloadBuffer(download)).equals(original)).toBe(true);

    await page.getByLabel("contact_email", { exact: true }).fill("page-error@example.com");
    await expect(page.locator(".doc-save-state")).toHaveText("Unsaved changes");
    await saveCurrentChanges(page);
    await expect(page.locator(".doc-save-state")).toHaveText("Changes saved");
    const savedDraft = await loadDraft(page, EVIDENCE_IDS.ev1);
    expect(savedDraft?.formValues.business_name.text).toBe(marker);
    expect(savedDraft?.formValues.contact_email.text).toBe("page-error@example.com");

    await page.getByRole("button", { name: "Previous page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-error")).toHaveCount(0);
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    const page1Canvas = page.locator('canvas[aria-label="Original page 1"]');
    await expect(page1Canvas).toBeVisible();
    await expect
      .poll(async () => await page1Canvas.evaluate((node) => (node as HTMLCanvasElement).width))
      .toBeGreaterThan(0);

    await page.reload();
    await expect(page.locator("h1")).toHaveText("Compliance dashboard");
    await openStudio(page, DOCUMENT_NAMES.ev1);
    await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 1 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await expect(page.getByLabel("business_name", { exact: true })).toHaveValue(marker);
    await expect(page.getByLabel("contact_email", { exact: true })).toHaveValue(
      "page-error@example.com",
    );
    await page.getByRole("button", { name: "Next page", exact: true }).click();
    await expect(page.locator(".doc-page-label")).toHaveText("Page 2 of 2");
    await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
    await expect(page.locator(".pdf-canvas-error")).toHaveCount(0);
    const page2Canvas = page.locator('canvas[aria-label="Original page 2"]');
    await expect(page2Canvas).toBeVisible();
    await expect
      .poll(async () => await page2Canvas.evaluate((node) => (node as HTMLCanvasElement).width))
      .toBeGreaterThan(0);
  });
});
