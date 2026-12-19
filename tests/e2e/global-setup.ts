import { ensureTesseractAssets } from "./tesseract-cache";

export default async function globalSetup(): Promise<void> {
  await ensureTesseractAssets();
}
