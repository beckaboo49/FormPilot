export type FormFieldType = "text" | "checkbox" | "dropdown" | "radio" | "optionlist" | "unsupported";

export interface FormFieldInfo {
  name: string;
  type: FormFieldType;
  typeLabel: string;
  value: string;
  checked: boolean;
  options: string[];
  readOnly: boolean;
  maxLength?: number;
  multiline?: boolean;
}

export interface FormFieldValue {
  text: string;
  checked: boolean;
  selected: string;
}

export interface PageSize {
  width: number;
  height: number;
}

export interface PdfAnalysis {
  pageCount: number;
  pageSizes: PageSize[];
  fields: FormFieldInfo[];
  warnings: string[];
}

export interface OverlayField {
  id: string;
  page: number;
  x: number;
  y: number;
  fontSize: number;
  label: string;
  value: string;
  kind: "text" | "check";
}

export interface OcrSuggestion {
  page: number;
  x: number;
  y: number;
  fontSize: number;
  label: string;
  kind: "text" | "check";
}

export interface StoredDocument {
  evidenceId: string;
  fileName: string;
  size: number;
  /** SHA-256 hex digest, or a local fallback fingerprint when Web Crypto is unavailable. */
  fingerprint: string;
  bytes: ArrayBuffer;
}

export interface StudioDraft {
  version: 1;
  fingerprint: string;
  formValues: Record<string, FormFieldValue>;
  overlayFields: OverlayField[];
  ocrText: string;
  ocrSuggestionCount: number;
  ocrDone: boolean;
}

export interface FillError {
  field: string;
  message: string;
}
