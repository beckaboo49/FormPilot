import { expect, test, type Page } from "@playwright/test";
import { corruptPdf, fillablePdf, notAPdf } from "./fixtures";
import {
  DOCUMENT_NAMES,
  EVIDENCE_IDS,
  downloadBuffer,
  evidenceRow,
  gotoEvidence,
  openApp,
  openAttachStudio,
  openStudio,
  putStoredPdf,
  storedDocumentInfo,
} from "./support";

async function installPdfjsProbe(page: Page, probePdf: Buffer, delayMs = 0): Promise<void> {
  const base64 = probePdf.toString("base64");
  await page.evaluate(
    async ({ base64, delayMs }) => {
      const pdfjsModuleUrl = "/src/lib/documents/pdfjs.ts";
      await import(/* @vite-ignore */ pdfjsModuleUrl);
      const depEntry = performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .find((name) => /\/node_modules\/\.vite\/deps\/pdfjs-dist\.js/.test(name));
      if (!depEntry) throw new Error("Could not find the pdfjs-dist dependency");
      const dep = await import(/* @vite-ignore */ depEntry);
      const raw = atob(base64);
      const data = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index += 1) data[index] = raw.charCodeAt(index);
      const task = dep.getDocument({ data });
      const taskPrototype = Object.getPrototypeOf(task);
      const promiseDescriptor = Object.getOwnPropertyDescriptor(taskPrototype, "promise");
      if (!promiseDescriptor?.get) throw new Error("Could not find the pdfjs loading promise");
      const doc = await task.promise;
      const docPrototype = Object.getPrototypeOf(doc);
      const originalDestroy = docPrototype.destroy;
      const scope = window as unknown as {
        __pdfProbe: { destroyCalls: number; delayMs: number };
      };
      scope.__pdfProbe = { destroyCalls: 0, delayMs };
      docPrototype.destroy = function (this: unknown, ...args: unknown[]) {
        scope.__pdfProbe.destroyCalls += 1;
        return originalDestroy.apply(this, args);
      };
      Object.defineProperty(taskPrototype, "promise", {
        configurable: promiseDescriptor.configurable,
        enumerable: promiseDescriptor.enumerable,
        get(this: unknown) {
          const promise = promiseDescriptor.get!.call(this);
          const delay = scope.__pdfProbe.delayMs;
          if (!delay) return promise;
          return promise.then(
            (loaded: unknown) =>
              new Promise((resolve) => {
                window.setTimeout(() => resolve(loaded), delay);
              }),
          );
        },
      });
      await doc.destroy();
      scope.__pdfProbe.destroyCalls = 0;
      scope.__pdfProbe.delayMs = delayMs;
    },
    { base64, delayMs },
  );
}

async function probeDestroyCalls(page: Page): Promise<number> {
  return await page.evaluate(
    () => (window as unknown as { __pdfProbe: { destroyCalls: number } }).__pdfProbe.destroyCalls,
  );
}

async function setDocumentsGetFailure(page: Page, fail: boolean): Promise<void> {
  await page.evaluate((shouldFail) => {
    const scope = window as unknown as {
      __origIdbGet?: typeof IDBObjectStore.prototype.get;
      __failDocumentsGet?: boolean;
    };
    if (!scope.__origIdbGet) {
      const original = IDBObjectStore.prototype.get;
      scope.__origIdbGet = original;
      IDBObjectStore.prototype.get = function (
        this: IDBObjectStore,
        ...args: Parameters<typeof original>
      ) {
        if (scope.__failDocumentsGet && this.name === "documents") {
          throw new DOMException("Storage read failed", "UnknownError");
        }
        return original.apply(this, args);
      } as typeof IDBObjectStore.prototype.get;
    }
    scope.__failDocumentsGet = shouldFail;
  }, fail);
}

async function chooseFile(
  page: Page,
  buttonName: string,
  fileName: string,
  mimeType: string,
  buffer: Buffer,
): Promise<void> {
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: buttonName, exact: true }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: fileName, mimeType, buffer });
}

test("shows a clear error for a damaged PDF and keeps the original available", async ({
  page,
}) => {
  const damaged = corruptPdf();
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev1, "damaged.pdf", damaged);
  await openStudio(page, DOCUMENT_NAMES.ev1);

  await expect(page.getByRole("heading", { name: "Cannot process this PDF" })).toBeVisible();
  const alert = page
    .getByRole("alert")
    .filter({ hasText: "This PDF could not be read. It may be damaged or use an unsupported PDF feature. The original file is kept, byte for byte." });
  await expect(alert).toBeVisible();
  await expect(page.getByRole("heading", { name: "The PDF tools could not load" })).toHaveCount(0);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download original (unchanged)", exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("damaged.pdf");
  expect((await downloadBuffer(download)).equals(damaged)).toBe(true);
  const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
  expect(stored?.bytes.equals(damaged)).toBe(true);
});

test("shows a storage error when the saved PDF record cannot be read", async ({ page }) => {
  const pdf = await fillablePdf();
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev1, "fillable.pdf", pdf);
  await setDocumentsGetFailure(page, true);
  await openStudio(page, DOCUMENT_NAMES.ev1);

  await expect(page.getByRole("alert").filter({ hasText: "Storage read failed" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back to evidence" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "The PDF tools could not load" })).toHaveCount(0);

  await setDocumentsGetFailure(page, false);
  await page.getByRole("button", { name: "Back to evidence" }).click();
  await expect(page.locator("h1")).toHaveText("Evidence");
  await evidenceRow(page, DOCUMENT_NAMES.ev1).getByRole("button", { name: "Open PDF" }).click();
  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
});

test("rejects non-PDF and damaged uploads without saving", async ({ page }) => {
  await openApp(page);
  await openAttachStudio(page, DOCUMENT_NAMES.ev1);
  await expect(page.getByText("No PDF is attached to this evidence record yet.")).toBeVisible();

  await chooseFile(page, "Upload PDF", "notes.txt", "text/plain", Buffer.from("plain text notes"));
  await expect(
    page.getByRole("alert").filter({ hasText: "Choose a PDF file. Other file types cannot be processed." }),
  ).toBeVisible();
  expect(await storedDocumentInfo(page, EVIDENCE_IDS.ev1)).toBeNull();
  await expect(page.getByRole("button", { name: "Upload PDF", exact: true })).toBeVisible();

  await chooseFile(page, "Upload PDF", "broken.pdf", "application/pdf", notAPdf());
  await expect(
    page.getByRole("alert").filter({ hasText: "This file is not a valid PDF. Nothing was saved." }),
  ).toBeVisible();
  expect(await storedDocumentInfo(page, EVIDENCE_IDS.ev1)).toBeNull();
  await expect(page.getByRole("button", { name: "Upload PDF", exact: true })).toBeVisible();

  const valid = await fillablePdf();
  await chooseFile(page, "Upload PDF", "uploaded.pdf", "application/pdf", valid);
  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
  const stored = await storedDocumentInfo(page, EVIDENCE_IDS.ev1);
  expect(stored?.fileName).toBe("uploaded.pdf");
  expect(stored?.bytes.equals(valid)).toBe(true);
});

test("destroys the PDF document when the page view unmounts", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  const pdf = await fillablePdf();
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev1, "fillable.pdf", pdf);
  await installPdfjsProbe(page, pdf);
  await openStudio(page, DOCUMENT_NAMES.ev1);
  await expect(page.locator(".notice").filter({ hasText: "Fillable PDF." })).toBeVisible();
  await expect(page.locator(".pdf-canvas-status")).toHaveCount(0);
  await expect.poll(() => probeDestroyCalls(page)).toBeGreaterThanOrEqual(1);

  await page.getByRole("button", { name: "Back to evidence" }).click();
  await expect(page.locator("h1")).toHaveText("Evidence");
  await expect.poll(() => probeDestroyCalls(page)).toBeGreaterThanOrEqual(2);
  expect(pageErrors).toEqual([]);
});

test("destroys a PDF document that loads after the page view has closed", async ({ page }) => {
  test.setTimeout(60_000);
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  const pdf = await fillablePdf();
  await openApp(page);
  await putStoredPdf(page, EVIDENCE_IDS.ev1, "fillable.pdf", pdf);
  await installPdfjsProbe(page, pdf, 1800);

  await openStudio(page, DOCUMENT_NAMES.ev1);
  await expect(page.getByText("Loading page 1…")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Back to evidence" }).click();
  await expect(page.locator("h1")).toHaveText("Evidence");

  await expect.poll(() => probeDestroyCalls(page), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  expect(pageErrors).toEqual([]);
});

test("shows a recoverable message when the PDF tools fail to load", async ({ page }) => {
  test.setTimeout(60_000);
  await openApp(page);
  await gotoEvidence(page);
  await page.route("**/src/components/DocumentStudio.tsx*", (route) => route.abort());
  const row = evidenceRow(page, DOCUMENT_NAMES.ev1);
  await expect(row.getByRole("button", { name: "Attach PDF" })).toBeVisible();
  await row.getByRole("button", { name: "Attach PDF" }).click();

  await expect(page.getByRole("heading", { name: "The PDF tools could not load" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload page", exact: true })).toBeVisible();
  await page.unroute("**/src/components/DocumentStudio.tsx*");
  await page.getByRole("button", { name: "Reload page", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Compliance dashboard");
});
