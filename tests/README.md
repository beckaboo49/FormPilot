# Browser regression tests

The project uses [Playwright Test](https://playwright.dev/) with Chromium. The suite
runs the real app in a browser, with one fresh browser context per test. Each test
therefore starts with empty `localStorage` and IndexedDB, and the context is closed
when the test ends.

## Setup

```bash
npm install
npx playwright install --with-deps chromium
```

The `--with-deps` step needs root or administrator rights. If Chromium is already
installed on the machine, only `npx playwright install chromium` is needed.

OCR tests use the real Tesseract engine. They do not download language data from
the internet during the test run. See "OCR assets" below.

## Run the tests

```bash
# Run the full suite
npm test

# Same command, explicit script name
npm run test:e2e

# Run one file
npx playwright test tests/e2e/preview.spec.ts

# Run tests whose title matches some text
npx playwright test --grep "unsaved"

# Watch the browser while tests run
npm run test:e2e:headed
```

Playwright starts its own Vite dev server at `http://127.0.0.1:4173`. Set
`E2E_PORT` to use a different port. The suite needs the dev server because some
tests import app modules such as `/src/lib/documents/drafts.ts` and patch the
loaded PDF libraries to control timing and check cleanup. It does not run against
the production preview.

On a failed test, Playwright writes a screenshot, trace and error context to
`test-results/`, and an HTML report to `playwright-report/`. Open them with:

```bash
npx playwright show-report
npx playwright show-trace test-results/<test-folder>/trace.zip
```

## OCR assets

Tesseract.js normally downloads three files on the first OCR run: the worker
script, the LSTM WebAssembly core and the English language data
(`eng.traineddata.gz`).

`tests/e2e/tesseract-cache.ts` caches these files in `.cache/tesseract`. Playwright's
global setup (`tests/e2e/global-setup.ts`) runs before the tests. It checks each
file's SHA-256 checksum. If a file is missing or damaged, it downloads the file
from jsDelivr with retries and checks the checksum again.

The OCR tests call `routeTesseractAssets()` before each test. This serves the
cached files to the browser with Playwright request routing. Any other jsDelivr
request is blocked. The real OCR engine still runs and the existing OCR
assertions are unchanged. OCR tests are never skipped. If the cache cannot be
prepared, the test run fails with a clear error before the tests start.

Set `TESSERACT_CACHE_DIR` to use a different cache folder.

## Continuous integration

`.github/workflows/ci.yml` is a GitHub Actions workflow. It runs on every push and
every pull request.

The workflow does these steps:

1. Checks out the repository.
2. Sets up Node.js 22 with npm caching.
3. Runs `npm ci` to install dependencies from `package-lock.json`.
4. Runs `npx playwright install --with-deps chromium` to install Chromium and its
   system libraries.
5. Restores `.cache/tesseract` with `actions/cache`. The cache key uses the
   operating system, `package-lock.json` and `tests/e2e/tesseract-cache.ts`.
   The first run downloads the files; later runs restore them from the cache.
   The checksum check still runs on every run and repairs a bad cache entry.
6. Runs `npm test`, the complete Playwright regression suite.
7. Runs `npm run build`, even when the test step fails, so both results are
   visible.
8. When any step fails, uploads `test-results/` and `playwright-report/` as the
   `playwright-failure-artifacts` workflow artifact. Keep it for 7 days. Traces and
   screenshots are kept on failure by `playwright.config.ts`.

Required configuration:

- The repository must be on GitHub with Actions enabled.
- The workflow needs no secrets. It uses the read-only `contents` permission.
- The runner needs network access for `npm ci`, the Playwright browser download
  and, on a cache miss, the Tesseract asset download.
- Optional: set `TESSERACT_CACHE_DIR` or `E2E_PORT` if the runner needs other paths
  or ports.

To inspect a failed run, open the workflow run on GitHub and download the
`playwright-failure-artifacts` artifact. Extract it and run
`npx playwright show-report` inside the extracted folder. To inspect one trace,
run `npx playwright show-trace <path-to-trace.zip>`.

## Test data and cleanup

- Every test gets a new browser context. Storage changes from one test cannot leak
  into another test.
- PDF fixtures are generated in memory by `tests/e2e/fixtures.ts`. No fixture files
  are written to the project folder.
- Downloaded files are kept inside Playwright's temporary folder for that test and
  are removed when the context closes.
- IndexedDB and `localStorage` changes live only in the temporary browser context.
- The Tesseract cache in `.cache/tesseract` is shared between runs on one machine.
  It contains only the public Tesseract worker, core and language files.

## Files

- `.github/workflows/ci.yml` runs the tests and build on GitHub Actions.
- `tests/e2e/fixtures.ts` builds fillable (one or more pages), text-only, scanned,
  blank-scanned, signature-only, damaged and exact-size PDFs.
- `tests/e2e/support.ts` has shared helpers for opening the studio, seeding a stored
  PDF, reading the encrypted draft database, reading downloads and extracting PDF
  text.
- `tests/e2e/tesseract-cache.ts` downloads, checks and serves the Tesseract assets.
- `tests/e2e/global-setup.ts` prepares the Tesseract assets before the tests start.
- `tests/e2e/document-encryption.spec.ts` covers encrypted PDF storage, fresh IVs,
  plaintext migration and migration failure recovery, unchanged drafts, unavailable
  Web Crypto, and damaged ciphertext. The 25 MB upload limit is covered in
  `upload-size.spec.ts`.
- `tests/e2e/deletion.spec.ts` covers evidence and requirement deletion, storage
  failure messages, keeping failed records visible, safe retry, orphan cleanup and
  keeping the encryption key store.
- `tests/e2e/drafts.spec.ts` covers encrypted draft storage, concurrent first saves
  and malformed draft rejection.
- `tests/e2e/draft-ui.spec.ts` covers encrypted save and reload recovery, plus the
  malformed draft notice and recovery through a new save.
- `tests/e2e/navigation.spec.ts` covers unsaved warnings, Save, Discard and Cancel,
  sidebar navigation guards, save failures and retry, `beforeunload`, Replace PDF
  and Remove PDF.
- `tests/e2e/ocr.spec.ts` covers OCR execution and recovery, OCR cancellation,
  replacing a PDF while OCR runs, and OCR runs that find no field areas.
- `tests/e2e/preview.spec.ts` covers preview staleness, a preview that finishes
  after an edit, download integrity, overlay-only previews, drag staleness,
  unsupported form fields, a preview generation failure with retry, and a form
  flatten failure with continued editing and retry.
- `tests/e2e/pdf-loading.spec.ts` covers damaged PDFs, storage read failures,
  upload validation, PDF page cleanup on unmount, a PDF page that finishes loading
  after it closed, and the PDF tools load-error message.
- `tests/e2e/render-error.spec.ts` covers PDF page failures after analysis: the
  original page view, the completed-copy preview, a PDF open failure, a page load
  failure, and a missing 2D canvas context. The tests check the page number and
  error message, that the studio, original PDF, draft and form data stay intact,
  and recovery by navigation and reload.
- `tests/e2e/upload-size.spec.ts` covers the 25 MB upload limit: a PDF one byte
  below the limit and one at the limit are accepted, and a PDF one byte above the
  limit is rejected with a clear error while the existing PDF and its saved
  entries stay unchanged.

## Scope notes

- Settings such as browser font rendering and network speed can change OCR timing.
  Tests wait for the app's status text instead of fixed timeouts where possible.
- The suite does not check the visual layout or styling of the app.
