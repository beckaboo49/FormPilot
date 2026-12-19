# Deployment to Cloudflare Pages

This is a static Vite and React application. It has no server, database, or runtime environment variables.

## Cloudflare Pages settings

Use these settings when you create the Pages project:

| Setting | Value |
| --- | --- |
| Framework preset | Vite |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Root directory | Repository root (leave the default) |
| Environment variables | None required |

Do not set `VITE_ALLOWED_HOSTS` for production. It is only for the local Vite dev server. `TESSERACT_CACHE_DIR` is only for Playwright tests.

The app has no client-side URL router, so it does not need a `_redirects` file for deep links. Vite's default root base path works on a `*.pages.dev` address. A custom paid domain is not required.

## Security headers

`public/_headers` is copied into `dist/_headers` by `npm run build`. Cloudflare Pages reads that file and applies these headers to all responses:

- `Strict-Transport-Security: max-age=31536000` (one year, without preload)
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `X-Frame-Options: DENY`
- A Content-Security-Policy for the resources this app uses.

The Content-Security-Policy allows:

- Same-origin scripts, the PDF.js worker, and blob downloads.
- `'wasm-unsafe-eval'` for the Tesseract WebAssembly core. It does not allow JavaScript `eval`.
- `https://cdn.jsdelivr.net` for the Tesseract worker, core, and English language data.
- `https://fonts.googleapis.com` and `https://fonts.gstatic.com` for the existing Google Fonts stylesheet and font files.
- Inline style attributes because React sets some element positions and widths with `style` attributes. `'unsafe-inline'` is allowed for styles only, not scripts.
- Blob workers for Tesseract.

## Verify the deployed site

1. Confirm the local production build:

   ```bash
   npm run build
   test -f dist/_headers
   cat dist/_headers
   ```

2. After deployment, open the HTTPS address Cloudflare provides, such as `https://<project>.pages.dev/`. Cloudflare Pages provides HTTPS for `*.pages.dev` without a paid domain. Check that the dashboard loads and that PDF upload, preview, download, and OCR work.

3. Check the response headers:

   ```bash
   curl -sSI https://<project>.pages.dev/
   ```

   Confirm the response is HTTPS and includes:

   ```text
   strict-transport-security: max-age=31536000
   x-content-type-options: nosniff
   referrer-policy: strict-origin-when-cross-origin
   x-frame-options: DENY
   content-security-policy: default-src 'self'; ...
   ```

   In browser developer tools, open Network, reload the page, and inspect the document response headers. The browser console should show no Content-Security-Policy violations.
