import { expect, test } from "@playwright/test";
import { STORAGE_KEY, openApp, readDraftsDb } from "./support";

const BASE_DRAFT = {
  version: 1,
  fingerprint: "fp-test",
  formValues: { business_name: { text: "valid", checked: false, selected: "" } },
  overlayFields: [
    {
      id: "ov-1",
      page: 0,
      x: 10,
      y: 20,
      fontSize: 11,
      label: "Name",
      value: "Value",
      kind: "text",
    },
  ],
  ocrText: "",
  ocrSuggestionCount: 0,
  ocrDone: false,
};

test.describe("encrypted draft storage", () => {
  test("stores drafts encrypted and decrypts them for the same browser", async ({ page }) => {
    await openApp(page);
    const marker = "SECRET-DRAFT-VALUE-7419";
    const draft = {
      ...BASE_DRAFT,
      formValues: { business_name: { text: marker, checked: false, selected: "" } },
      overlayFields: [
        {
          ...BASE_DRAFT.overlayFields[0],
          value: `Overlay ${marker}`,
        },
      ],
    };

    const loaded = await page.evaluate(async (draftInput) => {
      const draftsUrl = "/src/lib/documents/drafts.ts";
      const drafts = await import(/* @vite-ignore */ draftsUrl);
      await drafts.saveDraft("ev-1", draftInput);
      return await drafts.loadDraft("ev-1");
    }, draft);
    expect(loaded).toEqual(draft);

    const db = await readDraftsDb(page);
    expect(db.drafts).toHaveLength(1);
    expect(db.drafts[0].evidenceId).toBe("ev-1");
    expect(db.drafts[0].ivLength).toBe(12);
    expect(db.drafts[0].ciphertextByteLength).toBeGreaterThan(20);
    expect(db.drafts[0].ciphertextLatin1).not.toContain(marker);
    expect(db.drafts[0].ciphertextLatin1).not.toContain("business_name");
    expect(db.keys).toHaveLength(1);
    expect(db.keys[0]).toMatchObject({
      id: "studio-draft-key",
      type: "secret",
      extractable: false,
      algorithm: { name: "AES-GCM", length: 256 },
    });
    expect([...db.keys[0].usages].sort()).toEqual(["decrypt", "encrypt"]);

    const localStorageText = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    expect(localStorageText).not.toContain(marker);
    expect(STORAGE_KEY).toBe("tsa-compliance-evidence-v1");

    const result = await page.evaluate(async (markerInput) => {
      const draftsUrl = "/src/lib/documents/drafts.ts";
      const drafts = await import(/* @vite-ignore */ draftsUrl);
      const current = await drafts.loadDraft("ev-1");
      if (!current) throw new Error("Draft was not found");
      await drafts.saveDraft("ev-1", { ...current, ocrText: `updated ${markerInput}` });
      const updated = await drafts.loadDraft("ev-1");
      await drafts.deleteDraft("ev-1");
      const deleted = await drafts.loadDraft("ev-1");
      return { ocrText: updated?.ocrText ?? null, deleted };
    }, marker);
    expect(result.ocrText).toBe(`updated ${marker}`);
    expect(result.deleted).toBeNull();

    const afterDelete = await readDraftsDb(page);
    expect(afterDelete.drafts).toHaveLength(0);
    expect(afterDelete.keys).toHaveLength(1);
  });

  test("keeps one key when several first saves happen at the same time", async ({
    page,
    context,
  }) => {
    await openApp(page);
    const secondPage = await context.newPage();
    await secondPage.goto("/");
    await expect(secondPage.locator("h1")).toHaveText("Compliance dashboard");

    const draftFor = (number: number) => ({
      ...BASE_DRAFT,
      fingerprint: `fp-${number}`,
      formValues: { business_name: { text: `Concurrent secret ${number}`, checked: false, selected: "" } },
    });
    const drafts = [1, 2, 3, 4].map(draftFor);

    await Promise.all([
      page.evaluate(
        async ({ first, second }) => {
          const draftsUrl = "/src/lib/documents/drafts.ts";
          const draftsModule = await import(/* @vite-ignore */ draftsUrl);
          await Promise.all([
            draftsModule.saveDraft("ev-1", first),
            draftsModule.saveDraft("ev-2", second),
          ]);
        },
        { first: drafts[0], second: drafts[1] },
      ),
      secondPage.evaluate(
        async ({ third, fourth }) => {
          const draftsUrl = "/src/lib/documents/drafts.ts";
          const draftsModule = await import(/* @vite-ignore */ draftsUrl);
          await Promise.all([
            draftsModule.saveDraft("ev-3", third),
            draftsModule.saveDraft("ev-4", fourth),
          ]);
        },
        { third: drafts[2], fourth: drafts[3] },
      ),
    ]);

    const loaded = await page.evaluate(async () => {
      const draftsUrl = "/src/lib/documents/drafts.ts";
      const draftsModule = await import(/* @vite-ignore */ draftsUrl);
      const ids = ["ev-1", "ev-2", "ev-3", "ev-4"];
      const values = await Promise.all(ids.map((id) => draftsModule.loadDraft(id)));
      return values.map((value: { formValues: { business_name: { text: string } } } | null) =>
        value ? value.formValues.business_name.text : null,
      );
    });
    expect(loaded).toEqual(drafts.map((draft) => draft.formValues.business_name.text));

    const db = await readDraftsDb(page);
    expect(db.drafts).toHaveLength(4);
    expect(db.keys).toHaveLength(1);
    expect(db.keys[0].id).toBe("studio-draft-key");
    expect(db.keys[0].extractable).toBe(false);
    expect(db.keys[0].algorithm).toEqual({ name: "AES-GCM", length: 256 });
    await secondPage.close();
  });

  test("rejects malformed drafts when loading", async ({ page }) => {
    await openApp(page);
    const { ocrDone: _ocrDone, ...withoutOcrDone } = BASE_DRAFT;
    const cases = [
      { evidenceId: "bad-null-overlays", draft: { ...BASE_DRAFT, overlayFields: null } },
      {
        evidenceId: "bad-form-value",
        draft: {
          ...BASE_DRAFT,
          formValues: { business_name: { text: 5, checked: false, selected: "" } },
        },
      },
      {
        evidenceId: "bad-overlay-x",
        draft: {
          ...BASE_DRAFT,
          overlayFields: [{ ...BASE_DRAFT.overlayFields[0], x: "10" }],
        },
      },
      {
        evidenceId: "bad-negative-count",
        draft: { ...BASE_DRAFT, ocrSuggestionCount: -1 },
      },
      { evidenceId: "bad-version", draft: { ...BASE_DRAFT, version: 2 } },
      { evidenceId: "bad-missing-ocr-done", draft: withoutOcrDone },
    ];

    const outcomes = await page.evaluate(async (inputs) => {
      const draftsUrl = "/src/lib/documents/drafts.ts";
      const draftsModule = await import(/* @vite-ignore */ draftsUrl);
      const results: { label: string; rejected: boolean; message: string }[] = [];
      for (const item of inputs) {
        await draftsModule.saveDraft(item.evidenceId, item.draft);
        try {
          await draftsModule.loadDraft(item.evidenceId);
          results.push({ label: item.evidenceId, rejected: false, message: "" });
        } catch (error) {
          results.push({
            label: item.evidenceId,
            rejected: true,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return results;
    }, cases);

    for (const outcome of outcomes) {
      expect(outcome.rejected, outcome.label).toBe(true);
      expect(outcome.message, outcome.label).toBe("Saved changes use a damaged or unsupported format.");
    }
  });
});
