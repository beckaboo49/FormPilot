import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";

let fontRegistered = false;

function ensureFont(): void {
  if (fontRegistered) return;
  const fontPath = path.resolve("node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf");
  if (existsSync(fontPath)) GlobalFonts.registerFromPath(fontPath, "TestSans");
  fontRegistered = true;
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function toBase64(bytes: Buffer | Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export async function fillablePdf(pageCount = 1): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595.28, 841.89]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText("Compliance evidence form", { x: 50, y: 790, size: 18, font });

  const form = pdf.getForm();
  const name = form.createTextField("business_name");
  name.addToPage(page, { x: 50, y: 730, width: 300, height: 24 });

  const email = form.createTextField("contact_email");
  email.addToPage(page, { x: 50, y: 680, width: 300, height: 24 });

  const notes = form.createTextField("notes");
  notes.enableMultiline();
  notes.addToPage(page, { x: 50, y: 590, width: 400, height: 60 });

  const sector = form.createDropdown("sector");
  sector.addOptions(["Retail", "Construction", "Hospitality"]);
  sector.addToPage(page, { x: 50, y: 540, width: 200, height: 24 });

  const size = form.createRadioGroup("size");
  size.addOptionToPage("Small", page, { x: 50, y: 490, width: 14, height: 14 });
  size.addOptionToPage("Large", page, { x: 140, y: 490, width: 14, height: 14 });

  const agree = form.createCheckBox("agree");
  agree.addToPage(page, { x: 50, y: 440, width: 14, height: 14 });

  const reference = form.createTextField("reference");
  reference.setText("REF-001");
  reference.enableReadOnly();
  reference.addToPage(page, { x: 50, y: 390, width: 200, height: 24 });

  for (let index = 2; index <= pageCount; index += 1) {
    const extra = pdf.addPage([595.28, 841.89]);
    extra.drawText(`Page ${index}`, { x: 50, y: 790, size: 18, font });
  }

  return Buffer.from(await pdf.save());
}

export async function textOnlyPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595.28, 841.89]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText("Overlay only document", { x: 50, y: 760, size: 20, font });
  page.drawText("This page has text but no form fields.", { x: 50, y: 720, size: 12, font });
  return Buffer.from(await pdf.save());
}

function scannedPagePng(lines: string[]): Buffer {
  ensureFont();
  const canvas = createCanvas(1000, 1400);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, 1000, 1400);
  context.fillStyle = "#000000";
  context.font = "64px TestSans";
  for (let index = 0; index < lines.length; index += 1) {
    context.fillText(lines[index], 70, 190 + index * 150);
  }
  return canvas.toBuffer("image/png");
}

export async function scannedPdf(pageCount = 1): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(
    scannedPagePng([
      "Business name: ____________________",
      "Email address: ____________________",
      "Company size:",
    ]),
  );
  for (let index = 0; index < pageCount; index += 1) {
    const page = pdf.addPage([595.28, 841.89]);
    page.drawImage(image, { x: 0, y: 0, width: 595.28, height: 841.89 });
  }
  return Buffer.from(await pdf.save());
}

export async function blankScannedPdf(): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.addPage([595.28, 841.89]);
  return Buffer.from(await pdf.save());
}

export async function signatureOnlyPdf(): Promise<Buffer> {
  const base = await PDFDocument.create();
  const page = base.addPage([595.28, 841.89]);
  const font = await base.embedFont(StandardFonts.Helvetica);
  page.drawText("Agreement form", { x: 50, y: 780, size: 18, font });
  const button = base.getForm().createButton("signature_here");
  button.addToPage("Sign here", page, { x: 50, y: 700, width: 160, height: 36 });

  const pdf = await PDFDocument.load(await base.save(), { updateMetadata: false });
  const field = pdf.getForm().getFields()[0];
  const acro = (field as unknown as { acroField: {
    dict: { set: (key: PDFName, value: PDFName) => void; delete: (key: PDFName) => void };
    getWidgets: () => { dict: { delete: (key: PDFName) => void } }[];
  } }).acroField;
  acro.dict.set(PDFName.of("FT"), PDFName.of("Sig"));
  for (const key of ["A", "MK", "DA"]) acro.dict.delete(PDFName.of(key));
  for (const widget of acro.getWidgets()) {
    for (const key of ["AP", "MK", "DA", "A"]) widget.dict.delete(PDFName.of(key));
  }
  return Buffer.from(await pdf.save({ updateFieldAppearances: false }));
}

/**
 * Build a valid one-page PDF with a text layer and an exact byte length.
 * Padding sits inside an unreferenced stream so the page content stays small.
 */
export function pdfOfExactSize(targetBytes: number): Buffer {
  const content = "BT /F1 12 Tf 50 780 Td (Upload size fixture) Tj ET\n";
  const build = (padLength: number): Buffer => {
    let out = "%PDF-1.4\n";
    const offsets: number[] = [];
    const addObject = (number: number, body: string) => {
      offsets[number] = Buffer.byteLength(out, "latin1");
      out += `${number} 0 obj\n${body}\nendobj\n`;
    };
    addObject(1, "<< /Type /Catalog /Pages 2 0 R >>");
    addObject(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
    addObject(
      3,
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    );
    addObject(
      4,
      `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}endstream`,
    );
    addObject(5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    addObject(6, `<< /Length ${padLength} >>\nstream\n${" ".repeat(padLength)}\nendstream`);
    const xrefOffset = Buffer.byteLength(out, "latin1");
    out += "xref\n0 7\n0000000000 65535 f \n";
    for (let number = 1; number <= 6; number += 1) {
      out += `${String(offsets[number]).padStart(10, "0")} 00000 n \n`;
    }
    out += `trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
  };
  let padLength = Math.max(0, targetBytes - build(0).length);
  let result = build(padLength);
  for (let attempt = 0; attempt < 10 && result.length !== targetBytes; attempt += 1) {
    padLength += targetBytes - result.length;
    if (padLength < 0) throw new Error(`PDF target size ${targetBytes} is too small`);
    result = build(padLength);
  }
  if (result.length !== targetBytes) {
    throw new Error(`PDF size ${result.length} does not match target ${targetBytes}`);
  }
  return result;
}

export function corruptPdf(): Buffer {
  return Buffer.from("%PDF-1.7\n1 0 R 2 0 R\n");
}

export function notAPdf(): Buffer {
  return Buffer.from("This is a plain text file, not a PDF.");
}
