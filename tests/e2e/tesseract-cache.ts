import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserContext } from "@playwright/test";

interface TesseractAsset {
  fileName: string;
  url: string;
  sha256: string;
  contentType: string;
}

// The OCR tests run the real Tesseract worker. These are the exact files the
// app's tesseract.js 5.1.1 worker requests (English LSTM-only mode).
const TESSERACT_ASSETS: TesseractAsset[] = [
  {
    fileName: "worker.min.js",
    url: "https://cdn.jsdelivr.net/npm/tesseract.js@v5.1.1/dist/worker.min.js",
    sha256: "aca1229639fc9907d86f96e825955a2b7c5716d17f3bc3acd71f9c7ab66181fc",
    contentType: "application/javascript; charset=utf-8",
  },
  {
    fileName: "tesseract-core-simd-lstm.wasm.js",
    url: "https://cdn.jsdelivr.net/npm/tesseract.js-core@v5.1.1/tesseract-core-simd-lstm.wasm.js",
    sha256: "ce20eda9533cbed1e6c2b4276fbae1e0adc61b6754b5513084be601787b457cf",
    contentType: "application/javascript; charset=utf-8",
  },
  {
    fileName: "tesseract-core-lstm.wasm.js",
    url: "https://cdn.jsdelivr.net/npm/tesseract.js-core@v5.1.1/tesseract-core-lstm.wasm.js",
    sha256: "8f04aa0cc81e7bde33f80e92fa01a7a665f0b4884d098acf5de9c7104a11dfaa",
    contentType: "application/javascript; charset=utf-8",
  },
  {
    fileName: "eng.traineddata.gz",
    url: "https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
    sha256: "45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91",
    contentType: "application/gzip",
  },
];

const CACHE_DIR = process.env.TESSERACT_CACHE_DIR
  ? path.resolve(process.env.TESSERACT_CACHE_DIR)
  : path.resolve(".cache/tesseract");

const DOWNLOAD_ATTEMPTS = 4;
const DOWNLOAD_TIMEOUT_MS = 90_000;

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function assetPath(asset: TesseractAsset): string {
  return path.join(CACHE_DIR, asset.fileName);
}

async function hasValidAsset(asset: TesseractAsset): Promise<boolean> {
  try {
    const bytes = await readFile(assetPath(asset));
    return digest(bytes) === asset.sha256;
  } catch {
    return false;
  }
}

async function downloadAsset(asset: TesseractAsset): Promise<void> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(asset.url, {
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const actual = digest(bytes);
      if (actual !== asset.sha256) {
        throw new Error(`checksum mismatch (expected ${asset.sha256}, got ${actual})`);
      }
      await mkdir(CACHE_DIR, { recursive: true });
      const temporary = `${assetPath(asset)}.${process.pid}.tmp`;
      await writeFile(temporary, bytes);
      await rename(temporary, assetPath(asset));
      return;
    } catch (error) {
      lastError = error;
      if (attempt < DOWNLOAD_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      }
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(
    `Could not prepare the Tesseract asset ${asset.url} in ${CACHE_DIR}: ${reason}. ` +
      "Check the network connection, then run the tests again.",
  );
}

export async function ensureTesseractAssets(): Promise<void> {
  for (const asset of TESSERACT_ASSETS) {
    if (await hasValidAsset(asset)) continue;
    await downloadAsset(asset);
    if (!(await hasValidAsset(asset))) {
      throw new Error(`The Tesseract asset ${asset.fileName} failed validation after download.`);
    }
  }
}

/**
 * Serves the Tesseract worker, core and language files from the local cache.
 * This removes the first-run CDN download from OCR tests. Any unexpected
 * jsDelivr request is blocked instead of falling back to the network.
 */
export async function routeTesseractAssets(context: BrowserContext): Promise<void> {
  await ensureTesseractAssets();
  const bodies = new Map<string, { body: Buffer; contentType: string }>();
  for (const asset of TESSERACT_ASSETS) {
    const body = await readFile(assetPath(asset));
    if (digest(body) !== asset.sha256) {
      throw new Error(`The cached Tesseract asset ${asset.fileName} is damaged. Run the tests again.`);
    }
    bodies.set(asset.url, { body, contentType: asset.contentType });
  }

  await context.route("https://cdn.jsdelivr.net/**", async (route) => {
    const cached = bodies.get(route.request().url());
    if (!cached) {
      await route.abort("blockedbyclient");
      return;
    }
    await route.fulfill({ status: 200, contentType: cached.contentType, body: cached.body });
  });
}
