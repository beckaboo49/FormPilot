import {
  PDFBool,
  PDFButton,
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFName,
  PDFOptionList,
  PDFRadioGroup,
  PDFSignature,
  PDFTextField,
  StandardFonts,
  rgb,
} from "pdf-lib";
import type { PDFField } from "pdf-lib";
import type {
  FillError,
  FormFieldInfo,
  FormFieldType,
  FormFieldValue,
  OverlayField,
  PdfAnalysis,
} from "./types";
import { clamp } from "./utils";

const TEXT_COLOR = rgb(0.118, 0.145, 0.251);

function copyBytes(bytes: ArrayBuffer | Uint8Array): Uint8Array {
  return bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes.slice(0));
}

export function isChoiceField(type: FormFieldType): boolean {
  return type === "dropdown" || type === "radio" || type === "optionlist";
}

function toFieldInfo(field: PDFField): FormFieldInfo {
  const base = {
    name: field.getName(),
    value: "",
    checked: false,
    options: [] as string[],
    readOnly: field.isReadOnly(),
  };
  if (field instanceof PDFTextField) {
    return {
      ...base,
      type: "text",
      typeLabel: "Text field",
      value: field.getText() ?? "",
      maxLength: field.getMaxLength(),
      multiline: field.isMultiline(),
    };
  }
  if (field instanceof PDFCheckBox) {
    return { ...base, type: "checkbox", typeLabel: "Checkbox", checked: field.isChecked() };
  }
  if (field instanceof PDFDropdown) {
    return {
      ...base,
      type: "dropdown",
      typeLabel: "Dropdown list",
      value: field.getSelected()[0] ?? "",
      options: field.getOptions(),
    };
  }
  if (field instanceof PDFRadioGroup) {
    return {
      ...base,
      type: "radio",
      typeLabel: "Radio buttons",
      value: field.getSelected() ?? "",
      options: field.getOptions(),
    };
  }
  if (field instanceof PDFOptionList) {
    return {
      ...base,
      type: "optionlist",
      typeLabel: "List box",
      value: field.getSelected()[0] ?? "",
      options: field.getOptions(),
    };
  }
  if (field instanceof PDFSignature) {
    return { ...base, type: "unsupported", typeLabel: "Signature field" };
  }
  if (field instanceof PDFButton) {
    return { ...base, type: "unsupported", typeLabel: "Button" };
  }
  return { ...base, type: "unsupported", typeLabel: "Field type not supported" };
}

export async function analyzePdf(bytes: ArrayBuffer | Uint8Array): Promise<PdfAnalysis> {
  const pdfDoc = await PDFDocument.load(copyBytes(bytes), { updateMetadata: false });
  const pages = pdfDoc.getPages();
  const warnings: string[] = [];
  let hasRotatedPage = false;

  const pageSizes = pages.map((page) => {
    const rotation = ((page.getRotation().angle % 360) + 360) % 360;
    const size = page.getSize();
    const rotated = rotation === 90 || rotation === 270;
    if (rotated) hasRotatedPage = true;
    return rotated ? { width: size.height, height: size.width } : { width: size.width, height: size.height };
  });

  if (hasRotatedPage) {
    warnings.push(
      "Some pages are rotated sideways. Overlay entries on rotated pages may not line up. Check the completed copy before you use it.",
    );
  }

  const form = pdfDoc.getForm();
  const fields = form.getFields().map(toFieldInfo);

  return { pageCount: pages.length, pageSizes, fields, warnings };
}

export function initialFormValues(fields: FormFieldInfo[]): Record<string, FormFieldValue> {
  const values: Record<string, FormFieldValue> = {};
  for (const field of fields) {
    values[field.name] = {
      text: field.type === "text" ? field.value : "",
      checked: field.checked,
      selected: isChoiceField(field.type) ? field.value : "",
    };
  }
  return values;
}

export function isFormFieldFilled(field: FormFieldInfo, value: FormFieldValue | undefined): boolean {
  if (!value) return false;
  if (field.type === "checkbox") return value.checked;
  if (isChoiceField(field.type)) return value.selected.length > 0;
  return field.type === "text" && value.text.trim().length > 0;
}

function defaultFontSize(field: PDFTextField): number | null {
  try {
    const acro = field.acroField as unknown as { getDefaultAppearance?: () => string };
    const appearance = acro.getDefaultAppearance?.();
    if (!appearance) return null;
    const match = /\/[^\s]+\s+([\d.]+)\s+Tf/.exec(appearance);
    if (!match) return null;
    const size = Number(match[1]);
    return Number.isFinite(size) && size > 0 ? size : null;
  } catch {
    return null;
  }
}

export async function fillPdfFields(
  bytes: Uint8Array,
  values: Record<string, FormFieldValue>,
): Promise<{ bytes: Uint8Array; errors: FillError[] }> {
  const pdfDoc = await PDFDocument.load(copyBytes(bytes), { updateMetadata: false });
  const form = pdfDoc.getForm();
  const errors: FillError[] = [];

  for (const field of form.getFields()) {
    const name = field.getName();
    const value = values[name];
    if (!value || field.isReadOnly()) continue;
    try {
      if (field instanceof PDFTextField) {
        // pdf-lib estimates an auto font size for multiline fields from the box
        // height, which is far too large. Use a fixed, readable size instead.
        if (field.isMultiline()) {
          const size = defaultFontSize(field);
          if (size === null || size > 16) field.setFontSize(10);
        }
        field.setText(value.text.length > 0 ? value.text : undefined);
      } else if (field instanceof PDFCheckBox) {
        if (value.checked) field.check();
        else field.uncheck();
      } else if (
        field instanceof PDFDropdown ||
        field instanceof PDFRadioGroup ||
        field instanceof PDFOptionList
      ) {
        if (value.selected) field.select(value.selected);
        else field.clear();
      }
    } catch (error) {
      errors.push({
        field: name,
        message: error instanceof Error ? error.message : "This field could not be filled.",
      });
    }
  }

  try {
    form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  } catch {
    // The filled values are still saved in the fields if this entry cannot be set.
  }

  const out = await pdfDoc.save({ updateFieldAppearances: true });
  return { bytes: out, errors };
}

function stripLineBreaks(value: string): string {
  return value.replace(/\s*[\r\n]+\s*/g, " ").trim();
}

export async function buildOverlayPdf(
  bytes: Uint8Array,
  fields: OverlayField[],
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(copyBytes(bytes), { updateMetadata: false });
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const pages = pdfDoc.getPages();

  for (const field of fields) {
    const raw = stripLineBreaks(field.value);
    if (!raw) continue;
    const text = field.kind === "check" ? "X" : raw;
    const page = pages[field.page];
    if (!page) continue;
    const { width, height } = page.getSize();
    const fontSize = clamp(field.fontSize, 6, 48);
    const x = clamp(field.x, 0, Math.max(0, width - 2));
    const yTop = clamp(field.y, 0, Math.max(0, height - 2));
    const label = field.label.trim() || "entry";
    try {
      page.drawText(text, {
        x,
        y: height - yTop - fontSize * 0.8,
        size: fontSize,
        font,
        color: TEXT_COLOR,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "The text could not be drawn.";
      throw new Error(
        `The entry “${label}” could not be placed on the page. Some characters (for example emoji or non-Latin letters) are not supported by the PDF font. ${reason}`,
      );
    }
  }

  return await pdfDoc.save();
}

function isFillableField(field: PDFField): boolean {
  return (
    field instanceof PDFTextField ||
    field instanceof PDFCheckBox ||
    field instanceof PDFDropdown ||
    field instanceof PDFRadioGroup ||
    field instanceof PDFOptionList
  );
}

/**
 * Builds a display copy for the completed-PDF preview. Form fields are flattened
 * into the page so the preview shows their filled values. The downloaded copy
 * keeps the original fields. If flattening fails, `flattened` is false so the
 * caller can stop the download instead of showing an incomplete preview.
 */
export async function buildPreviewBytes(
  bytes: Uint8Array,
): Promise<{ bytes: Uint8Array; flattened: boolean }> {
  try {
    const pdfDoc = await PDFDocument.load(copyBytes(bytes), { updateMetadata: false });
    const form = pdfDoc.getForm();
    const fields = form.getFields();
    if (fields.length === 0 || fields.every((field) => !isFillableField(field))) {
      return { bytes, flattened: true };
    }
    form.flatten();
    return { bytes: await pdfDoc.save(), flattened: true };
  } catch {
    // Some field types (for example buttons or signatures) cannot be flattened.
    // Remove them from the preview copy only, then try again.
  }
  try {
    const pdfDoc = await PDFDocument.load(copyBytes(bytes), { updateMetadata: false });
    const form = pdfDoc.getForm();
    for (const field of form.getFields()) {
      if (!isFillableField(field)) form.removeField(field);
    }
    if (form.getFields().length === 0) return { bytes, flattened: false };
    form.flatten();
    return { bytes: await pdfDoc.save(), flattened: true };
  } catch {
    return { bytes, flattened: false };
  }
}
