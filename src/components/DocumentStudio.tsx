import { useEffect, useMemo, useRef, useState } from "react";
import { makeId } from "../lib/compliance";
import {
  analyzePdf,
  buildOverlayPdf,
  buildPreviewBytes,
  fillPdfFields,
  initialFormValues,
  isChoiceField,
  isFormFieldFilled,
} from "../lib/documents/pdfEngine";
import { detectTextLayer, runOcr } from "../lib/documents/pdfjs";
import { deleteDraft, loadDraft, saveDraft } from "../lib/documents/drafts";
import { deleteDocument, getDocument, putDocument } from "../lib/documents/store";
import type {
  FormFieldInfo,
  FormFieldValue,
  OverlayField,
  PdfAnalysis,
  StoredDocument,
  StudioDraft,
} from "../lib/documents/types";
import { clamp, round1, sha256Hex } from "../lib/documents/utils";
import type { Evidence } from "../types";
import PdfPageCanvas from "./PdfPageCanvas";
import UnsavedChangesDialog from "./UnsavedChangesDialog";

interface Props {
  evidence: Evidence;
  onBack: () => void;
  onDocChange: () => void;
  leaveGuardRef?: { current: ((next: () => void) => void) | null };
}

type OcrState = "idle" | "running" | "done" | "error";

interface SavedBaseline {
  formValues: Record<string, FormFieldValue>;
  overlayFields: OverlayField[];
  ocrText: string;
  ocrDone: boolean;
  ocrSuggestionCount: number;
}

function snapshotOf(data: {
  formValues: Record<string, FormFieldValue>;
  overlayFields: OverlayField[];
  ocrText: string;
  ocrDone: boolean;
}): string {
  return JSON.stringify({
    formValues: data.formValues,
    overlayFields: data.overlayFields,
    ocrText: data.ocrText,
    ocrDone: data.ocrDone,
  });
}

const MAX_PDF_BYTES = 25 * 1024 * 1024;
const A4_PAGE = { width: 595.28, height: 841.89 };
const EMPTY_FIELD_VALUE: FormFieldValue = { text: "", checked: false, selected: "" };

function formatBytes(size: number): string {
  if (size < 1024) return `${size} bytes`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function completedName(fileName: string): string {
  return /\.pdf$/i.test(fileName) ? `completed-${fileName}` : `completed-${fileName}.pdf`;
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function describePdfError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  if (/encrypt|password/i.test(raw)) {
    return "This PDF is encrypted or password protected. The app cannot fill or edit it. Download the original copy and complete it in another app.";
  }
  return "This PDF could not be read. It may be damaged or use an unsupported PDF feature. The original file is kept, byte for byte.";
}

function describeOcrError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  if (/fetch|network|load|import|worker|timeout/i.test(raw)) {
    return "OCR could not run. The first OCR run downloads text data from the internet, so check the connection and try again. You can also place fields manually.";
  }
  return "OCR could not read this document. You can still place fields manually and drag them into place.";
}

function downloadBytes(bytes: ArrayBuffer | Uint8Array, fileName: string): void {
  let copy: ArrayBuffer;
  if (bytes instanceof ArrayBuffer) {
    copy = bytes.slice(0);
  } else {
    const view = new Uint8Array(bytes.byteLength);
    view.set(bytes);
    copy = view.buffer;
  }
  const blob = new Blob([copy], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export default function DocumentStudio({ evidence, onBack, onDocChange, leaveGuardRef }: Props) {
  const [doc, setDoc] = useState<StoredDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [uploadError, setUploadError] = useState("");
  const [busyUpload, setBusyUpload] = useState(false);

  const [analysis, setAnalysis] = useState<PdfAnalysis | null>(null);
  const [hasTextLayer, setHasTextLayer] = useState<boolean | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState("");

  const [formValues, setFormValues] = useState<Record<string, FormFieldValue>>({});
  const [overlayFields, setOverlayFields] = useState<OverlayField[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  const [ocrState, setOcrState] = useState<OcrState>("idle");
  const [ocrPercent, setOcrPercent] = useState(0);
  const [ocrLabel, setOcrLabel] = useState("");
  const [ocrText, setOcrText] = useState("");
  const [ocrError, setOcrError] = useState("");
  const [ocrSuggestionCount, setOcrSuggestionCount] = useState(0);

  const [result, setResult] = useState<{
    previewBytes: Uint8Array;
    downloadBytes: Uint8Array;
  } | null>(null);
  const [stale, setStale] = useState(false);
  const [building, setBuilding] = useState(false);
  const [buildError, setBuildError] = useState("");
  const [buildNotes, setBuildNotes] = useState<string[]>([]);

  const [baseline, setBaseline] = useState<SavedBaseline | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [draftLoadNote, setDraftLoadNote] = useState("");
  const [leavePrompt, setLeavePrompt] = useState<{ proceed: () => void } | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [stageWidth, setStageWidth] = useState(0);
  const dragRef = useRef<{
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const jobRef = useRef(0);
  const ocrAbortRef = useRef<AbortController | null>(null);
  const buildTokenRef = useRef(0);
  const contentVersionRef = useRef(0);

  const leaveHandlerRef = useRef<(proceed: () => void) => void>(() => {});

  useEffect(() => {
    return () => {
      jobRef.current += 1;
      ocrAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!leaveGuardRef) return;
    const handler = (proceed: () => void) => leaveHandlerRef.current(proceed);
    leaveGuardRef.current = handler;
    return () => {
      if (leaveGuardRef.current === handler) leaveGuardRef.current = null;
    };
  }, [leaveGuardRef]);

  const workingSnapshot = useMemo(
    () => snapshotOf({ formValues, overlayFields, ocrText, ocrDone: ocrState === "done" }),
    [formValues, overlayFields, ocrText, ocrState],
  );
  const baselineSnapshot = useMemo(
    () => (baseline === null ? null : snapshotOf(baseline)),
    [baseline],
  );
  const isDirty = baselineSnapshot !== null && workingSnapshot !== baselineSnapshot;

  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  function resetEditorState() {
    buildTokenRef.current += 1;
    contentVersionRef.current += 1;
    ocrAbortRef.current?.abort();
    ocrAbortRef.current = null;
    setAnalysis(null);
    setHasTextLayer(null);
    setAnalyzeError("");
    setFormValues({});
    setOverlayFields([]);
    setSelectedId(null);
    setPage(0);
    setOcrState("idle");
    setOcrPercent(0);
    setOcrLabel("");
    setOcrText("");
    setOcrError("");
    setOcrSuggestionCount(0);
    setResult(null);
    setStale(false);
    setBuildError("");
    setBuildNotes([]);
    setBuilding(false);
    dragRef.current = null;
    setBaseline(null);
    setSaved(false);
    setSaving(false);
    setSaveError("");
    setDraftLoadNote("");
    setLeavePrompt(null);
  }

  async function startOcr(record: StoredDocument, token: number) {
    ocrAbortRef.current?.abort();
    const controller = new AbortController();
    ocrAbortRef.current = controller;
    setOcrState("running");
    setOcrError("");
    setOcrText("");
    setOcrPercent(0);
    setOcrSuggestionCount(0);
    setOcrLabel("Loading OCR text data…");
    try {
      const ocr = await runOcr(
        record.bytes.slice(0),
        (progress) => {
          if (token !== jobRef.current) return;
          const overall = Math.round(
            ((progress.page - 1 + progress.progress) / progress.pageCount) * 100,
          );
          setOcrPercent(Math.max(0, Math.min(100, overall)));
          const status = progress.status.toLowerCase();
          if (status.includes("recognizing")) {
            setOcrLabel(`Reading page ${progress.page} of ${progress.pageCount}…`);
          } else if (status.includes("lang") || status.includes("traineddata")) {
            setOcrLabel("Loading OCR text data (first time only)…");
          } else if (status.includes("initializ")) {
            setOcrLabel("Starting OCR…");
          } else {
            setOcrLabel(`Preparing page ${progress.page} of ${progress.pageCount}…`);
          }
        },
        controller.signal,
      );
      if (controller.signal.aborted || token !== jobRef.current) return;
      const suggestions: OverlayField[] = ocr.suggestions.map((item, index) => ({
        ...item,
        id: makeId(),
        value: "",
        label: item.label || `Entry ${index + 1}`,
      }));
      markChanged();
      setOverlayFields((prev) => [...prev, ...suggestions]);
      setOcrSuggestionCount(suggestions.length);
      setOcrText(ocr.text);
      setOcrPercent(100);
      setOcrState("done");
    } catch (error) {
      if (controller.signal.aborted || token !== jobRef.current) return;
      setOcrError(describeOcrError(error));
      setOcrState("error");
    } finally {
      if (ocrAbortRef.current === controller) ocrAbortRef.current = null;
    }
  }

  async function analyze(record: StoredDocument) {
    const token = ++jobRef.current;
    setAnalyzing(true);
    resetEditorState();

    let nextAnalysis: PdfAnalysis;
    try {
      nextAnalysis = await analyzePdf(record.bytes.slice(0));
    } catch (error) {
      if (token !== jobRef.current) return;
      setAnalyzeError(describePdfError(error));
      setAnalyzing(false);
      return;
    }
    if (token !== jobRef.current) return;

    let draft: StudioDraft | null = null;
    try {
      draft = await loadDraft(evidence.id);
    } catch {
      if (token !== jobRef.current) return;
      setDraftLoadNote("Saved changes for this PDF could not be loaded in this browser.");
    }
    if (token !== jobRef.current) return;

    let textLayer: boolean | null = null;
    try {
      textLayer = await detectTextLayer(record.bytes.slice(0));
    } catch {
      textLayer = null;
    }
    if (token !== jobRef.current) return;

    const initial = initialFormValues(nextAnalysis.fields);
    const restored = draft && draft.fingerprint === record.fingerprint ? draft : null;
    const nextFormValues = restored ? { ...initial, ...restored.formValues } : initial;
    const nextOverlayFields = restored ? restored.overlayFields : [];
    const nextOcrText = restored ? restored.ocrText : "";
    const nextOcrDone = restored ? restored.ocrDone : false;
    const nextOcrSuggestionCount = restored ? restored.ocrSuggestionCount : 0;

    setAnalysis(nextAnalysis);
    setFormValues(nextFormValues);
    setOverlayFields(nextOverlayFields);
    setOcrText(nextOcrText);
    setOcrState(nextOcrDone ? "done" : "idle");
    setOcrSuggestionCount(nextOcrSuggestionCount);
    setHasTextLayer(textLayer);
    setBaseline({
      formValues: nextFormValues,
      overlayFields: nextOverlayFields,
      ocrText: nextOcrText,
      ocrDone: nextOcrDone,
      ocrSuggestionCount: nextOcrSuggestionCount,
    });
    setSaved(Boolean(restored));
    setAnalyzing(false);

    if (nextAnalysis.fields.length === 0 && textLayer === false && !nextOcrDone) {
      void startOcr(record, token);
    }
  }

  useEffect(() => {
    let cancelled = false;
    jobRef.current += 1;
    setLoading(true);
    setLoadError("");
    setUploadError("");
    getDocument(evidence.id)
      .then((found) => {
        if (cancelled) return;
        setDoc(found ?? null);
        setLoading(false);
        if (found) void analyze(found);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(messageOf(error, "The saved PDF could not be opened in this browser."));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [evidence.id]);

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const update = () => setStageWidth(node.clientWidth);
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [doc, analysis]);

  const originalBytes = useMemo(
    () => (doc ? new Uint8Array(doc.bytes.slice(0)) : null),
    [doc],
  );

  const pageSizes = analysis?.pageSizes ?? [];
  const pageCount = analysis?.pageCount ?? 0;
  const pageSize = pageSizes[page] ?? A4_PAGE;
  const stageScale = stageWidth > 0 && pageSize.width > 0 ? stageWidth / pageSize.width : 0;
  const fieldsOnPage = overlayFields.filter((field) => field.page === page);
  const selectedField = overlayFields.find((field) => field.id === selectedId) ?? null;
  const supportedFields = analysis ? analysis.fields.filter((field) => field.type !== "unsupported") : [];
  const unsupportedFields = analysis ? analysis.fields.filter((field) => field.type === "unsupported") : [];

  function markChanged() {
    contentVersionRef.current += 1;
    setStale(true);
  }

  function requestLeave(proceed: () => void) {
    if (!isDirty) {
      proceed();
      return;
    }
    setSaveError("");
    setLeavePrompt({ proceed });
  }

  function revertToSaved() {
    buildTokenRef.current += 1;
    contentVersionRef.current += 1;
    setBuilding(false);
    if (baseline) {
      if (!baseline.ocrDone) {
        jobRef.current += 1;
        ocrAbortRef.current?.abort();
        ocrAbortRef.current = null;
        if (ocrState === "done" || ocrState === "running") {
          setOcrState("idle");
          setOcrSuggestionCount(baseline.ocrSuggestionCount);
          setOcrError("");
        }
      }
      setFormValues(baseline.formValues);
      setOverlayFields(baseline.overlayFields);
      setOcrText(baseline.ocrText);
    }
    setSelectedId(null);
    setResult(null);
    setStale(false);
    setBuildError("");
    setBuildNotes([]);
    setSaveError("");
    dragRef.current = null;
  }

  async function saveChanges(): Promise<boolean> {
    if (!doc || baseline === null || saving) return false;
    const draft: StudioDraft = {
      version: 1,
      fingerprint: doc.fingerprint,
      formValues,
      overlayFields,
      ocrText,
      ocrSuggestionCount,
      ocrDone: ocrState === "done",
    };
    setSaving(true);
    setSaveError("");
    setDraftLoadNote("");
    try {
      await saveDraft(evidence.id, draft);
      setBaseline({
        formValues: draft.formValues,
        overlayFields: draft.overlayFields,
        ocrText: draft.ocrText,
        ocrDone: draft.ocrDone,
        ocrSuggestionCount: draft.ocrSuggestionCount,
      });
      setSaved(true);
      return true;
    } catch (error) {
      setSaveError(
        messageOf(
          error,
          "Your changes could not be saved in this browser. Your entries are still on this page.",
        ),
      );
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handlePromptSave() {
    const proceed = leavePrompt?.proceed;
    const ok = await saveChanges();
    if (!ok) return;
    setLeavePrompt(null);
    proceed?.();
  }

  function handlePromptDiscard() {
    const proceed = leavePrompt?.proceed;
    setLeavePrompt(null);
    revertToSaved();
    proceed?.();
  }

  function handlePromptCancel() {
    setLeavePrompt(null);
    setSaveError("");
  }

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploadError("");
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
      setUploadError("Choose a PDF file. Other file types cannot be processed.");
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      setUploadError("This PDF is larger than 25 MB. Choose a smaller file.");
      return;
    }
    if (
      doc &&
      !window.confirm(
        "Replace the saved original PDF? The current original and any placed entries will be removed from this browser.",
      )
    ) {
      return;
    }
    setBusyUpload(true);
    try {
      const buffer = await file.arrayBuffer();
      const head = new TextDecoder("latin1").decode(new Uint8Array(buffer.slice(0, 5)));
      if (head !== "%PDF-") {
        setUploadError("This file is not a valid PDF. Nothing was saved.");
        return;
      }
      const fingerprint = await sha256Hex(buffer.slice(0));
      const record: StoredDocument = {
        evidenceId: evidence.id,
        fileName: file.name,
        size: file.size,
        fingerprint,
        bytes: buffer,
      };
      await putDocument(record);
      await deleteDraft(evidence.id).catch(() => undefined);
      setDoc(record);
      onDocChange();
      await analyze(record);
    } catch (error) {
      setUploadError(
        messageOf(
          error,
          "The PDF could not be saved in this browser. Check that the browser allows local storage for this site.",
        ),
      );
    } finally {
      setBusyUpload(false);
    }
  }

  async function removeDocument() {
    if (!doc) return;
    if (
      !window.confirm(
        "Remove the saved PDF from this browser? The evidence record stays. This cannot be undone.",
      )
    ) {
      return;
    }
    try {
      await deleteDocument(evidence.id);
      await deleteDraft(evidence.id).catch(() => undefined);
      jobRef.current += 1;
      resetEditorState();
      setDoc(null);
      setLoadError("");
      onDocChange();
    } catch (error) {
      setLoadError(messageOf(error, "The saved PDF could not be removed from this browser."));
    }
  }

  function updateFormValue(name: string, patch: Partial<FormFieldValue>) {
    setFormValues((prev) => ({
      ...prev,
      [name]: { ...(prev[name] ?? EMPTY_FIELD_VALUE), ...patch },
    }));
    markChanged();
  }

  function addOverlayField(kind: "text" | "check") {
    if (!analysis) return;
    const size = analysis.pageSizes[page] ?? A4_PAGE;
    const countOnPage = overlayFields.filter((field) => field.page === page).length;
    const index = overlayFields.length + 1;
    const field: OverlayField = {
      id: makeId(),
      page,
      x: 48,
      y: clamp(48 + countOnPage * 22, 8, Math.max(8, size.height - 24)),
      fontSize: 11,
      label: kind === "check" ? `Check mark ${index}` : `Field ${index}`,
      value: "",
      kind,
    };
    setOverlayFields((prev) => [...prev, field]);
    setSelectedId(field.id);
    markChanged();
  }

  function updateOverlayField(id: string, patch: Partial<OverlayField>) {
    setOverlayFields((prev) => prev.map((field) => (field.id === id ? { ...field, ...patch } : field)));
    markChanged();
  }

  function deleteOverlayField(id: string) {
    setOverlayFields((prev) => prev.filter((field) => field.id !== id));
    setSelectedId((current) => (current === id ? null : current));
    markChanged();
  }

  function startDrag(event: React.PointerEvent<HTMLDivElement>, field: OverlayField) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    setSelectedId(field.id);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      id: field.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: field.x,
      originY: field.y,
      moved: false,
    };
  }

  function moveDrag(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !stageScale) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    drag.moved = true;
    const nextX = clamp(round1(drag.originX + dx / stageScale), 0, Math.max(0, pageSize.width - 4));
    const nextY = clamp(round1(drag.originY + dy / stageScale), 0, Math.max(0, pageSize.height - 4));
    setOverlayFields((prev) =>
      prev.map((field) => (field.id === drag.id ? { ...field, x: nextX, y: nextY } : field)),
    );
    markChanged();
  }

  function endDrag(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // The pointer capture may already be released.
    }
    dragRef.current = null;
  }

  function handleMarkerKey(event: React.KeyboardEvent<HTMLDivElement>, field: OverlayField) {
    const step = event.shiftKey ? 10 : 1;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    if (dx === 0 && dy === 0) {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        setSelectedId(field.id);
      }
      return;
    }
    event.preventDefault();
    setSelectedId(field.id);
    updateOverlayField(field.id, {
      x: clamp(field.x + dx, 0, Math.max(0, pageSize.width - 4)),
      y: clamp(field.y + dy, 0, Math.max(0, pageSize.height - 4)),
    });
  }

  async function buildPreview() {
    if (!doc || !analysis) return;
    const buildToken = ++buildTokenRef.current;
    const contentVersion = contentVersionRef.current;
    setBuilding(true);
    setBuildError("");
    setBuildNotes([]);
    try {
      const hasFormValues = supportedFields.some(
        (field) => !field.readOnly && isFormFieldFilled(field, formValues[field.name]),
      );
      const hasFormChanges = supportedFields.some((field) => {
        if (field.readOnly) return false;
        const value = formValues[field.name] ?? EMPTY_FIELD_VALUE;
        if (field.type === "checkbox") return value.checked !== field.checked;
        if (field.type === "text") return value.text !== field.value;
        return value.selected !== field.value;
      });
      const overlayCount = overlayFields.filter((field) => field.value.trim().length > 0).length;
      if (!hasFormValues && !hasFormChanges && overlayCount === 0) {
        setBuildError("Enter at least one value before you preview the completed copy.");
        return;
      }

      let bytes: Uint8Array = new Uint8Array(doc.bytes.slice(0));
      const notes: string[] = [];
      if (supportedFields.length > 0) {
        const filled = await fillPdfFields(bytes, formValues);
        bytes = filled.bytes;
        for (const item of filled.errors) {
          notes.push(`The field “${item.field}” was not filled. ${item.message}`);
        }
      }
      if (overlayCount > 0) {
        bytes = await buildOverlayPdf(bytes, overlayFields);
      }
      const preview = await buildPreviewBytes(bytes);
      if (!preview.flattened) {
        throw new Error(
          "The preview could not show the filled form fields, so the download is blocked. Use a PDF reader to complete this form, or use overlay entries instead.",
        );
      }
      if (buildToken !== buildTokenRef.current) return;
      setResult({ previewBytes: preview.bytes, downloadBytes: bytes });
      setBuildNotes(notes);
      setStale(contentVersion !== contentVersionRef.current);
    } catch (error) {
      if (buildToken !== buildTokenRef.current) return;
      setResult(null);
      setStale(false);
      setBuildError(
        messageOf(error, "The completed copy could not be built. The original file is not changed."),
      );
    } finally {
      if (buildToken === buildTokenRef.current) setBuilding(false);
    }
  }

  function renderFormField(field: FormFieldInfo, index: number) {
    const value = formValues[field.name] ?? EMPTY_FIELD_VALUE;
    const id = `doc-field-${index}`;
    const readOnly = field.readOnly;
    const readOnlyHint = readOnly ? " · Read only in the original PDF" : "";

    if (field.type === "checkbox") {
      return (
        <div className="field" key={field.name}>
          <label className="doc-check" htmlFor={id}>
            <input
              id={id}
              type="checkbox"
              checked={value.checked}
              disabled={readOnly}
              onChange={(event) => updateFormValue(field.name, { checked: event.target.checked })}
            />
            <span>{field.name}</span>
          </label>
          <span className="hint">
            {field.typeLabel}
            {readOnlyHint}
          </span>
        </div>
      );
    }

    if (isChoiceField(field.type)) {
      return (
        <div className="field" key={field.name}>
          <label htmlFor={id}>{field.name}</label>
          <select
            id={id}
            value={value.selected}
            disabled={readOnly}
            onChange={(event) => updateFormValue(field.name, { selected: event.target.value })}
          >
            <option value="">— Leave blank —</option>
            {field.options.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
          <span className="hint">
            {field.typeLabel}
            {readOnlyHint}
          </span>
        </div>
      );
    }

    const hint = `${field.typeLabel}${
      field.maxLength ? ` · Maximum ${field.maxLength} characters` : ""
    }${readOnlyHint}`;

    if (field.multiline) {
      return (
        <div className="field field-wide" key={field.name}>
          <label htmlFor={id}>{field.name}</label>
          <textarea
            id={id}
            rows={2}
            value={value.text}
            maxLength={field.maxLength}
            disabled={readOnly}
            onChange={(event) => updateFormValue(field.name, { text: event.target.value })}
          />
          <span className="hint">{hint}</span>
        </div>
      );
    }

    return (
      <div className="field" key={field.name}>
        <label htmlFor={id}>{field.name}</label>
        <input
          id={id}
          type="text"
          value={value.text}
          maxLength={field.maxLength}
          disabled={readOnly}
          onChange={(event) => updateFormValue(field.name, { text: event.target.value })}
        />
        <span className="hint">{hint}</span>
      </div>
    );
  }

  const previewPages = analysis?.pageCount ?? 0;
  leaveHandlerRef.current = requestLeave;

  return (
    <div className="stack doc-studio">
      <div className="doc-top">
        <button
          type="button"
          className="btn btn-ghost btn-small"
          onClick={() => requestLeave(onBack)}
        >
          Back to evidence
        </button>
        {doc && analysis && (
          <div className="doc-save-bar">
            {isDirty ? (
              <span className="doc-save-state doc-save-state-dirty" role="status">
                Unsaved changes
              </span>
            ) : saved ? (
              <span className="doc-save-state doc-save-state-saved" role="status">
                Changes saved
              </span>
            ) : null}
            <button
              type="button"
              className="btn btn-primary btn-small"
              onClick={() => void saveChanges()}
              disabled={!isDirty || saving}
            >
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>
        )}
      </div>
      {saveError && !leavePrompt && (
        <p className="notice notice-error" role="alert">
          {saveError}
        </p>
      )}
      {draftLoadNote && !leavePrompt && (
        <p className="notice notice-error" role="alert">
          {draftLoadNote}
        </p>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">PDF document</h2>
          <span className="panel-meta">{evidence.documentName}</span>
        </div>
        <p className="panel-note doc-lead">
          The original PDF is stored in this browser and never changed. Your entries go into a separate
          completed copy that you can preview and download.
        </p>
        <input
          ref={fileRef}
          type="file"
          accept="application/pdf,.pdf"
          className="doc-file-input"
          onChange={handleFile}
          aria-label="Choose a PDF file"
        />
        {uploadError && (
          <p className="notice notice-error" role="alert">
            {uploadError}
          </p>
        )}
        {loading ? (
          <p className="panel-note">Opening the saved PDF…</p>
        ) : loadError ? (
          <p className="notice notice-error" role="alert">
            {loadError}
          </p>
        ) : !doc ? (
          <>
            <p className="doc-file-state">No PDF is attached to this evidence record yet.</p>
            <div className="doc-button-row">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => fileRef.current?.click()}
                disabled={busyUpload}
              >
                {busyUpload ? "Saving the original…" : "Upload PDF"}
              </button>
            </div>
            <p className="hint doc-hint">
              PDF only, up to 25 MB. Fillable forms, text PDFs and scanned PDFs are supported.
            </p>
          </>
        ) : (
          <>
            <div className="doc-meta-row">
              <span>
                <strong>{doc.fileName}</strong>
              </span>
              <span>{formatBytes(doc.size)}</span>
              {analysis && (
                <span>
                  {analysis.pageCount} page{analysis.pageCount === 1 ? "" : "s"}
                </span>
              )}
              <span>
                Fingerprint <code title={doc.fingerprint}>{doc.fingerprint.slice(0, 16)}…</code>
              </span>
            </div>
            <div className="doc-button-row">
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => downloadBytes(doc.bytes, doc.fileName)}
              >
                Download original (unchanged)
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={() => requestLeave(() => fileRef.current?.click())}
                disabled={busyUpload}
              >
                {busyUpload ? "Saving…" : "Replace PDF"}
              </button>
              <button
                type="button"
                className="btn-link danger"
                onClick={() => requestLeave(() => void removeDocument())}
              >
                Remove PDF
              </button>
            </div>
          </>
        )}
      </section>

      {doc && analyzing && (
        <section className="panel">
          <p className="panel-note">Reading the PDF and checking its fields…</p>
        </section>
      )}

      {doc && analyzeError && (
        <section className="panel">
          <h2 className="panel-title">Cannot process this PDF</h2>
          <p className="notice notice-error doc-spaced" role="alert">
            {analyzeError}
          </p>
          <p className="panel-note">
            The original file is kept unchanged. Use “Download original (unchanged)” above to keep a
            copy.
          </p>
        </section>
      )}

      {doc && analysis && (
        <>
          <section className="panel">
            <h2 className="panel-title">How this document can be completed</h2>
            {analysis.fields.length > 0 ? (
              <p className="notice notice-info doc-spaced">
                <strong>Fillable PDF.</strong> The app found {analysis.fields.length} form field
                {analysis.fields.length === 1 ? "" : "s"}. Your entries go into the original fields, so
                the layout, tables, checkboxes and field positions stay as they are.
              </p>
            ) : hasTextLayer === false ? (
              ocrState === "running" ? (
                <div className="notice notice-info doc-spaced">
                  <p>
                    <strong>Scanned or image-based PDF.</strong> This PDF has no text layer. OCR is
                    reading the pages to find text and possible field areas. {ocrLabel} {ocrPercent}%
                  </p>
                  <div className="progress doc-progress">
                    <div className="progress-fill" style={{ width: `${ocrPercent}%` }} />
                  </div>
                </div>
              ) : ocrState === "error" ? (
                <div className="notice doc-spaced">
                  <p>
                    <strong>Scanned or image-based PDF.</strong> This PDF has no text layer, so direct
                    field filling is not possible. OCR could not run. Place fields manually below.
                  </p>
                  <p>{ocrError}</p>
                  <div className="actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => {
                        if (doc) void startOcr(doc, jobRef.current);
                      }}
                    >
                      Try OCR again
                    </button>
                  </div>
                </div>
              ) : ocrState === "done" ? (
                <p className="notice notice-info doc-spaced">
                  <strong>Scanned or image-based PDF.</strong> OCR finished and found{" "}
                  {ocrSuggestionCount} possible field area{ocrSuggestionCount === 1 ? "" : "s"}. OCR is
                  not exact. Check each label and position, drag fields to move them, and add fields
                  manually where needed.
                  {ocrSuggestionCount === 0
                    ? " OCR did not find clear blanks or boxes, so add fields manually."
                    : ""}
                </p>
              ) : (
                <p className="notice notice-info doc-spaced">
                  <strong>Scanned or image-based PDF.</strong> This PDF has no text layer. OCR will look
                  for text and possible field areas.
                </p>
              )
            ) : hasTextLayer === true ? (
              <p className="notice notice-info doc-spaced">
                <strong>No fillable fields.</strong> This PDF has a text layer but no form fields, so
                direct editing is not possible. Use the overlay fields below to place entries on the
                page. The original page stays underneath, unchanged.
              </p>
            ) : (
              <p className="notice doc-spaced">
                <strong>No fillable fields.</strong> The app could not check this PDF for a text layer.
                Direct editing is not possible. Use the overlay fields below and check the positions by
                eye.
              </p>
            )}

            {unsupportedFields.length > 0 && (
              <p className="notice doc-spaced">
                <strong>Not all fields can be filled directly.</strong> {unsupportedFields.length} field
                {unsupportedFields.length === 1 ? "" : "s"} cannot be filled in place:{" "}
                {unsupportedFields.map((field) => `${field.name} (${field.typeLabel.toLowerCase()})`).join(", ")}.
                Use an overlay entry for {unsupportedFields.length === 1 ? "it" : "them"} instead.
              </p>
            )}
            {analysis.warnings.map((warning) => (
              <p className="notice doc-spaced" key={warning}>
                {warning}
              </p>
            ))}
          </section>

          {supportedFields.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Fill the original form fields</h2>
                <span className="panel-meta">
                  {analysis.fields.length} field{analysis.fields.length === 1 ? "" : "s"}
                </span>
              </div>
              <p className="panel-note doc-lead">
                Type values below. The app fills the original fields when you build the completed copy.
              </p>
              <div className="doc-fields-grid">{supportedFields.map(renderFormField)}</div>
            </section>
          )}

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">
                {analysis.fields.length > 0 ? "Overlay entries (optional)" : "Overlay fields"}
              </h2>
              <span className="panel-meta">{overlayFields.length} placed</span>
            </div>
            <p className="panel-note doc-lead">
              Add an entry, then drag it onto the correct spot on the page. The original page is not
              changed. Your entry is drawn on top in the completed copy.
            </p>

            <div className="doc-editor">
              <div className="doc-stage">
                <div className="doc-stage-bar">
                  <div className="doc-pager">
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => setPage((current) => Math.max(0, current - 1))}
                      disabled={page === 0}
                    >
                      Previous page
                    </button>
                    <span className="doc-page-label">
                      Page {page + 1} of {pageCount}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}
                      disabled={page >= pageCount - 1}
                    >
                      Next page
                    </button>
                  </div>
                  <div className="doc-add-buttons">
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => addOverlayField("text")}
                    >
                      Add text field
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-small"
                      onClick={() => addOverlayField("check")}
                    >
                      Add check mark
                    </button>
                  </div>
                </div>

                <div className="doc-page-wrap" ref={wrapRef}>
                  {originalBytes && (
                    <PdfPageCanvas
                      bytes={originalBytes}
                      pageNumber={page + 1}
                      alt={`Original page ${page + 1}`}
                    />
                  )}
                  {stageScale > 0 &&
                    fieldsOnPage.map((field) => {
                      const isEmpty = field.kind === "check" ? !field.value : !field.value.trim();
                      const text =
                        field.kind === "check"
                          ? field.value
                            ? "X"
                            : "☐"
                          : field.value.trim() || field.label || "Empty field";
                      return (
                        <div
                          key={field.id}
                          className={[
                            "doc-overlay-field",
                            field.id === selectedId ? "doc-overlay-field-selected" : "",
                            isEmpty ? "doc-overlay-field-empty" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          style={{
                            left: `${field.x * stageScale}px`,
                            top: `${field.y * stageScale}px`,
                            fontSize: `${Math.max(field.fontSize * stageScale, 9)}px`,
                          }}
                          role="button"
                          tabIndex={0}
                          aria-label={`${field.kind === "check" ? "Check mark" : "Text field"}: ${
                            isEmpty ? field.label || "empty" : text
                          }. Drag or use the arrow keys to move.`}
                          onPointerDown={(event) => startDrag(event, field)}
                          onPointerMove={moveDrag}
                          onPointerUp={endDrag}
                          onPointerCancel={endDrag}
                          onKeyDown={(event) => handleMarkerKey(event, field)}
                          onClick={(event) => {
                            event.stopPropagation();
                            setSelectedId(field.id);
                          }}
                        >
                          {text}
                        </div>
                      );
                    })}
                </div>
                <p className="hint doc-hint">
                  Drag a field to move it. Use the arrow keys for small moves. Select a field to edit
                  it.
                </p>
              </div>

              <div className="doc-side">
                {selectedField ? (
                  <div className="doc-field-editor">
                    <h3 className="doc-subtitle">
                      {selectedField.kind === "check" ? "Check mark" : "Text entry"} · Page{" "}
                      {selectedField.page + 1}
                    </h3>
                    <div className="field">
                      <label htmlFor="doc-ov-label">Label (for your reference)</label>
                      <input
                        id="doc-ov-label"
                        value={selectedField.label}
                        onChange={(event) =>
                          updateOverlayField(selectedField.id, { label: event.target.value })
                        }
                        placeholder="For example: Business name"
                      />
                    </div>
                    {selectedField.kind === "check" ? (
                      <label className="doc-check" htmlFor="doc-ov-check">
                        <input
                          id="doc-ov-check"
                          type="checkbox"
                          checked={selectedField.value !== ""}
                          onChange={(event) =>
                            updateOverlayField(selectedField.id, {
                              value: event.target.checked ? "X" : "",
                            })
                          }
                        />
                        <span>Place an X in this spot</span>
                      </label>
                    ) : (
                      <div className="field">
                        <label htmlFor="doc-ov-value">Value to place on the page</label>
                        <input
                          id="doc-ov-value"
                          value={selectedField.value}
                          onChange={(event) =>
                            updateOverlayField(selectedField.id, { value: event.target.value })
                          }
                          placeholder="Text shown on the completed copy"
                        />
                      </div>
                    )}
                    <div className="field">
                      <label htmlFor="doc-ov-size">Text size (points)</label>
                      <input
                        id="doc-ov-size"
                        type="number"
                        min={6}
                        max={48}
                        step={1}
                        value={selectedField.fontSize}
                        onChange={(event) => {
                          const next = Number(event.target.value);
                          if (Number.isFinite(next)) {
                            updateOverlayField(selectedField.id, {
                              fontSize: clamp(Math.round(next), 6, 48),
                            });
                          }
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      className="btn-link danger"
                      onClick={() => deleteOverlayField(selectedField.id)}
                    >
                      Remove this field
                    </button>
                  </div>
                ) : (
                  <p className="doc-empty-side">
                    Select a field on the page or in the list to edit it.
                  </p>
                )}

                {overlayFields.length > 0 && (
                  <ul className="doc-field-list">
                    {overlayFields.map((field, index) => (
                      <li key={field.id}>
                        <button
                          type="button"
                          className={
                            field.id === selectedId
                              ? "doc-field-row doc-field-row-active"
                              : "doc-field-row"
                          }
                          onClick={() => {
                            setSelectedId(field.id);
                            setPage(field.page);
                          }}
                        >
                          <span className="doc-field-row-title">
                            {index + 1}.{" "}
                            {field.kind === "check"
                              ? field.value
                                ? "Checked"
                                : field.label || "Check mark"
                              : field.value.trim() || field.label || "Empty field"}
                          </span>
                          <span className="doc-field-row-meta">
                            Page {field.page + 1} · {field.kind === "check" ? "Check" : "Text"}
                            {field.value.trim() ? "" : " · Empty"}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {ocrState === "done" && ocrText.trim().length > 0 && (
              <details className="doc-ocr-text">
                <summary>Recognized text from OCR</summary>
                <pre>{ocrText}</pre>
              </details>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Preview and download</h2>
            </div>
            <p className="panel-note doc-lead">
              Build a preview of the completed copy and check it before you download. The original file
              is not changed.
            </p>

            {buildNotes.length > 0 && (
              <div className="notice doc-spaced" role="status">
                <strong>Some entries were not filled.</strong>
                <ul className="doc-notes">
                  {buildNotes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              </div>
            )}
            {buildError && (
              <p className="notice notice-error doc-spaced" role="alert">
                {buildError}
              </p>
            )}
            {result && stale && (
              <p className="notice doc-spaced" role="status">
                Your entries changed after this preview. Select “Preview completed PDF again” to refresh
                the preview before you download.
              </p>
            )}

            <div className="doc-button-row">
              <button
                type="button"
                className={result && !stale ? "btn btn-ghost" : "btn btn-primary"}
                onClick={() => void buildPreview()}
                disabled={building}
              >
                {building
                  ? "Building preview…"
                  : result
                    ? "Preview completed PDF again"
                    : "Preview completed PDF"}
              </button>
              {result && !stale && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => downloadBytes(result.downloadBytes, completedName(doc.fileName))}
                >
                  Download completed PDF
                </button>
              )}
            </div>

            {buildNotes.length > 0 && (
              <p className="hint doc-hint">
                The download includes the filled entries. The notes above list what was not filled.
              </p>
            )}

            {result && (
              <>
                <div className="doc-preview-heading">
                  <p className="doc-preview-title">
                    Preview of the completed copy — {completedName(doc.fileName)}
                  </p>
                  <p className="hint">
                    This is what the completed copy looks like. The original file stays unchanged.
                  </p>
                </div>
                <div className="doc-preview-pages">
                  {Array.from({ length: previewPages }, (_, index) => (
                    <div
                      className={
                        stale ? "doc-preview-page doc-preview-page-stale" : "doc-preview-page"
                      }
                      key={index}
                    >
                      <PdfPageCanvas
                        bytes={result.previewBytes}
                        pageNumber={index + 1}
                        alt={`Completed copy, page ${index + 1}`}
                      />
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        </>
      )}

      <UnsavedChangesDialog
        open={leavePrompt !== null}
        saving={saving}
        error={saveError}
        onSave={() => void handlePromptSave()}
        onDiscard={handlePromptDiscard}
        onCancel={handlePromptCancel}
      />
    </div>
  );
}
