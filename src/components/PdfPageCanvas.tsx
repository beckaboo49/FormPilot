import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { openPdf } from "../lib/documents/pdfjs";

interface Props {
  bytes: Uint8Array;
  pageNumber: number;
  alt?: string;
}

export default function PdfPageCanvas({ bytes, pageNumber, alt }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    let doc: PDFDocumentProxy | null = null;
    setState("loading");
    setMessage("");

    (async () => {
      try {
        const loaded = await openPdf(bytes);
        if (cancelled) {
          void loaded.destroy();
          return;
        }
        doc = loaded;
        const canvas = canvasRef.current;
        if (!canvas) return;
        const page = await loaded.getPage(pageNumber);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(2, 1600 / base.width) });
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("This browser cannot draw PDF pages.");
        await page.render({ canvasContext: context, viewport }).promise;
        if (!cancelled) setState("ready");
      } catch (error) {
        if (!cancelled) {
          setMessage(error instanceof Error ? error.message : "This page could not be shown.");
          setState("error");
        }
      }
    })();

    return () => {
      cancelled = true;
      if (doc) void doc.destroy();
    };
  }, [bytes, pageNumber]);

  return (
    <div className="pdf-canvas-wrap">
      <canvas ref={canvasRef} className="pdf-canvas" aria-label={alt ?? `Page ${pageNumber}`} />
      {state === "loading" && <p className="pdf-canvas-status">Loading page {pageNumber}…</p>}
      {state === "error" && (
        <p className="pdf-canvas-status pdf-canvas-error">
          Page {pageNumber} could not be shown. {message}
        </p>
      )}
    </div>
  );
}
