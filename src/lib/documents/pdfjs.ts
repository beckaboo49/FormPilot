import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { OcrSuggestion } from "./types";
import { round1 } from "./utils";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export async function openPdf(bytes: ArrayBuffer | Uint8Array): Promise<PDFDocumentProxy> {
  const data = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0));
  return await pdfjsLib.getDocument({ data }).promise;
}

export async function detectTextLayer(bytes: ArrayBuffer | Uint8Array): Promise<boolean> {
  const doc = await openPdf(bytes);
  try {
    const pagesToCheck = Math.min(doc.numPages, 5);
    for (let pageNumber = 1; pageNumber <= pagesToCheck; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const content = await page.getTextContent();
      const hasText = content.items.some((item) => "str" in item && item.str.trim().length > 0);
      page.cleanup();
      if (hasText) return true;
    }
    return false;
  } finally {
    await doc.destroy();
  }
}

interface OcrBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface OcrWord {
  text: string;
  bbox: OcrBox;
}

interface OcrLine {
  text: string;
  bbox: OcrBox;
  words?: OcrWord[];
}

interface OcrBlock {
  paragraphs?: { lines?: OcrLine[] }[];
}

interface OcrProgress {
  status: string;
  progress: number;
  page: number;
  pageCount: number;
}

interface OcrResult {
  text: string;
  suggestions: OcrSuggestion[];
}

const CHECKBOX_TOKEN = /^(?:[□☐☑✓✔√■▢◻]|\[[\s_]*\]|\([\s_]*\))$/;

function cleanLabel(text: string): string {
  return text
    .replace(/_{2,}/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[:\-–—]+$/, "")
    .trim()
    .slice(0, 60);
}

function suggestionsFromLines(
  lines: OcrLine[],
  page: number,
  scale: number,
  pageWidth: number,
  pageHeight: number,
): OcrSuggestion[] {
  const out: OcrSuggestion[] = [];
  const seen = new Set<string>();

  const add = (suggestion: OcrSuggestion) => {
    if (out.length >= 30) return;
    if (suggestion.x < 0 || suggestion.y < 0) return;
    if (suggestion.x > pageWidth - 12 || suggestion.y > pageHeight - 8) return;
    const key = `${Math.round(suggestion.x / 6)}:${Math.round(suggestion.y / 6)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(suggestion);
  };

  for (const line of lines) {
    const lineText = (line.text ?? "").replace(/\s+/g, " ").trim();
    if (!lineText) continue;
    const words = line.words ?? [];
    const lineHeightPt = (line.bbox.y1 - line.bbox.y0) / scale;
    const fontSize = Math.round(Math.min(14, Math.max(8, lineHeightPt * 0.72)) * 2) / 2;
    let foundOnLine = false;

    for (const word of words) {
      const token = word.text.trim();
      if (!CHECKBOX_TOKEN.test(token)) continue;
      const label = cleanLabel(lineText.replace(token, " ")) || "Check box";
      add({
        page,
        x: round1(word.bbox.x0 / scale),
        y: round1(word.bbox.y0 / scale),
        fontSize,
        label,
        kind: "check",
      });
      foundOnLine = true;
    }

    const blankWords = words.filter((word) => /_{2,}/.test(word.text));
    if (blankWords.length > 0) {
      const first = blankWords[0];
      add({
        page,
        x: round1(first.bbox.x0 / scale),
        y: round1(first.bbox.y0 / scale),
        fontSize,
        label: cleanLabel(lineText) || "Text entry",
        kind: "text",
      });
      foundOnLine = true;
    }

    if (!foundOnLine && /:\s*$/.test(lineText)) {
      const x = line.bbox.x1 / scale + 8;
      if (pageWidth - x > 60) {
        add({
          page,
          x: round1(x),
          y: round1(line.bbox.y0 / scale),
          fontSize,
          label: cleanLabel(lineText) || "Text entry",
          kind: "text",
        });
      }
    }
  }

  return out;
}

export async function runOcr(
  bytes: ArrayBuffer | Uint8Array,
  onProgress: (progress: OcrProgress) => void,
  signal?: AbortSignal,
): Promise<OcrResult> {
  const doc = await openPdf(bytes);
  const pageCount = doc.numPages;
  let currentPage = 1;
  let suggestions: OcrSuggestion[] = [];
  const texts: string[] = [];

  try {
    // OCR is only needed for scanned PDFs, so load the OCR library on demand.
    const { createWorker } = await import("tesseract.js");
    const worker = await createWorker("eng", 1, {
      logger: (message: { status?: string; progress?: number }) => {
        onProgress({
          status: message.status ?? "",
          progress: typeof message.progress === "number" ? message.progress : 0,
          page: currentPage,
          pageCount,
        });
      },
    });

    try {
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
        // Stop before the next page if the user left or replaced the PDF.
        if (signal?.aborted) break;
        currentPage = pageNumber;
        onProgress({ status: "loading page", progress: 0, page: pageNumber, pageCount });
        const page = await doc.getPage(pageNumber);
        const base = page.getViewport({ scale: 1 });
        const scale = Math.min(2, 2000 / base.width);
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("This browser cannot draw the page for OCR.");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: context, viewport }).promise;

        const result = await worker.recognize(canvas);
        const data = result.data as unknown as { text?: string; blocks?: OcrBlock[] | null };
        const lines: OcrLine[] = [];
        for (const block of data.blocks ?? []) {
          for (const paragraph of block.paragraphs ?? []) {
            for (const line of paragraph.lines ?? []) lines.push(line);
          }
        }
        texts.push(data.text ?? "");
        suggestions = suggestions.concat(
          suggestionsFromLines(lines, pageNumber - 1, scale, base.width, base.height),
        );
        page.cleanup();
      }
    } finally {
      await worker.terminate();
    }
  } finally {
    await doc.destroy();
  }

  return {
    text: texts.join("\n\n").slice(0, 12000),
    suggestions: suggestions.slice(0, 80),
  };
}
