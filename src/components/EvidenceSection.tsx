import { Suspense, lazy, useEffect, useState } from "react";
import { formatDate, isExpired } from "../lib/compliance";
import { listDocumentIds } from "../lib/documents/store";
import type { Evidence, EvidenceInput, Requirement } from "../types";
import StatusPill from "./StatusPill";
import StudioErrorBoundary from "./StudioErrorBoundary";

// PDF and OCR tools are large. Load them only when a user opens a PDF.
const DocumentStudio = lazy(() => import("./DocumentStudio"));

interface Props {
  requirements: Requirement[];
  evidence: Evidence[];
  onAdd: (input: EvidenceInput) => void;
  onUpdate: (id: string, input: EvidenceInput) => void;
  onDelete: (id: string) => void | Promise<void>;
  leaveGuardRef: { current: ((next: () => void) => void) | null };
}

function todayValue(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate(),
  ).padStart(2, "0")}`;
}

function emptyInput(requirementId: string): EvidenceInput {
  return {
    requirementId,
    documentName: "",
    description: "",
    recordedDate: todayValue(),
    expirationDate: "",
  };
}

export default function EvidenceSection({
  requirements,
  evidence,
  onAdd,
  onUpdate,
  onDelete,
  leaveGuardRef,
}: Props) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [values, setValues] = useState<EvidenceInput>(() => emptyInput(requirements[0]?.id ?? ""));
  const [openEvidenceId, setOpenEvidenceId] = useState<string | null>(null);
  const [docIds, setDocIds] = useState<string[]>([]);
  const [docListError, setDocListError] = useState("");

  function refreshDocs() {
    listDocumentIds()
      .then((ids) => {
        setDocIds(ids);
        setDocListError("");
      })
      .catch(() => {
        setDocListError("Saved PDFs could not be checked in this browser.");
      });
  }

  useEffect(() => {
    refreshDocs();
  }, []);

  function requirementTitle(id: string): string {
    return requirements.find((item) => item.id === id)?.title ?? "Requirement removed";
  }

  function openAdd() {
    if (requirements.length === 0) return;
    setEditingId(null);
    setValues(emptyInput(requirements[0].id));
    setFormOpen(true);
  }

  function openEdit(item: Evidence) {
    setEditingId(item.id);
    setValues({
      requirementId: item.requirementId,
      documentName: item.documentName,
      description: item.description,
      recordedDate: item.recordedDate,
      expirationDate: item.expirationDate,
    });
    setFormOpen(true);
  }

  function closeForm() {
    setFormOpen(false);
    setEditingId(null);
    setValues(emptyInput(requirements[0]?.id ?? ""));
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!values.requirementId || !values.documentName.trim() || !values.recordedDate) return;
    const input: EvidenceInput = {
      requirementId: values.requirementId,
      documentName: values.documentName.trim(),
      description: values.description.trim(),
      recordedDate: values.recordedDate,
      expirationDate: values.expirationDate,
    };
    if (editingId) {
      onUpdate(editingId, input);
    } else {
      onAdd(input);
    }
    closeForm();
  }

  const sorted = [...evidence].sort((a, b) => b.recordedDate.localeCompare(a.recordedDate));
  const openRecord = openEvidenceId ? evidence.find((item) => item.id === openEvidenceId) : undefined;

  if (openRecord) {
    return (
      <StudioErrorBoundary>
        <Suspense
          fallback={
            <div className="panel">
              <p className="panel-note">Loading the PDF tools…</p>
            </div>
          }
        >
          <DocumentStudio
            evidence={openRecord}
            leaveGuardRef={leaveGuardRef}
            onBack={() => {
              setOpenEvidenceId(null);
              refreshDocs();
            }}
            onDocChange={refreshDocs}
          />
        </Suspense>
      </StudioErrorBoundary>
    );
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <p className="toolbar-note">
          Record each document once. Use the expiration date to catch evidence that needs a renewal.
        </p>
        <button
          type="button"
          className="btn btn-primary"
          onClick={openAdd}
          disabled={requirements.length === 0}
          title={requirements.length === 0 ? "Add a requirement first" : undefined}
        >
          Record evidence
        </button>
      </div>

      {requirements.length === 0 && (
        <p className="notice">Add a requirement before you record evidence. Each evidence record belongs to one requirement.</p>
      )}

      {docListError && <p className="notice">{docListError} Records may show “Attach PDF” until storage works again.</p>}

      {formOpen && (
        <form className="panel form-panel" onSubmit={submit}>
          <h2 className="panel-title">{editingId ? "Edit evidence" : "New evidence"}</h2>
          <div className="form-grid">
            <div className="field field-wide">
              <label htmlFor="ev-requirement">Requirement</label>
              <select
                id="ev-requirement"
                value={values.requirementId}
                onChange={(event) => setValues({ ...values, requirementId: event.target.value })}
                required
              >
                {requirements.map((requirement) => (
                  <option key={requirement.id} value={requirement.id}>
                    {requirement.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="field field-wide">
              <label htmlFor="ev-name">Document name</label>
              <input
                id="ev-name"
                value={values.documentName}
                onChange={(event) => setValues({ ...values, documentName: event.target.value })}
                placeholder="For example: Fire Risk Assessment 2026.pdf"
                required
              />
            </div>
            <div className="field">
              <label htmlFor="ev-recorded">Date recorded</label>
              <input
                id="ev-recorded"
                type="date"
                value={values.recordedDate}
                onChange={(event) => setValues({ ...values, recordedDate: event.target.value })}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="ev-expiration">Expiration date</label>
              <input
                id="ev-expiration"
                type="date"
                value={values.expirationDate}
                onChange={(event) => setValues({ ...values, expirationDate: event.target.value })}
              />
              <span className="hint">Leave blank if the document does not expire.</span>
            </div>
            <div className="field field-wide">
              <label htmlFor="ev-description">Description</label>
              <textarea
                id="ev-description"
                rows={3}
                value={values.description}
                onChange={(event) => setValues({ ...values, description: event.target.value })}
                placeholder="Who signed it, what it covers, or where the original is kept."
              />
            </div>
          </div>
          <div className="actions">
            <button type="submit" className="btn btn-primary">
              {editingId ? "Save changes" : "Add evidence"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={closeForm}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Evidence records</h2>
          <span className="panel-meta">{evidence.length} total</span>
        </div>

        {sorted.length === 0 ? (
          <p className="empty">No evidence recorded yet. Select “Record evidence” to add the first document.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Document</th>
                  <th>Requirement</th>
                  <th>Recorded</th>
                  <th>Expires</th>
                  <th>Status</th>
                  <th className="col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((item) => {
                  const expired = isExpired(item.expirationDate);
                  return (
                    <tr key={item.id}>
                      <td>
                        <p className="cell-title">{item.documentName}</p>
                        {item.description && <p className="cell-sub">{item.description}</p>}
                        {docIds.includes(item.id) && (
                          <p className="cell-sub">
                            <span className="tag">PDF attached</span>
                          </p>
                        )}
                      </td>
                      <td>{requirementTitle(item.requirementId)}</td>
                      <td>{formatDate(item.recordedDate)}</td>
                      <td>{formatDate(item.expirationDate)}</td>
                      <td>
                        <StatusPill status={expired ? "Expired" : "Complete"} />
                      </td>
                      <td className="col-actions">
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn-link"
                            onClick={() => setOpenEvidenceId(item.id)}
                          >
                            {docIds.includes(item.id) ? "Open PDF" : "Attach PDF"}
                          </button>
                          <button type="button" className="btn-link" onClick={() => openEdit(item)}>
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn-link danger"
                            onClick={() => void onDelete(item.id)}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
