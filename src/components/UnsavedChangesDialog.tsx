import { useEffect } from "react";

interface Props {
  open: boolean;
  saving: boolean;
  error: string;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}

export default function UnsavedChangesDialog({
  open,
  saving,
  error,
  onSave,
  onDiscard,
  onCancel,
}: Props) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, saving, onCancel]);

  if (!open) return null;

  return (
    <div className="doc-modal-backdrop">
      <div className="doc-modal" role="dialog" aria-modal="true" aria-labelledby="doc-unsaved-title">
        <h2 className="doc-modal-title" id="doc-unsaved-title">
          You have unsaved changes
        </h2>
        <p className="doc-modal-text">
          Save your form entries, placed entries and OCR results before you leave this PDF?
        </p>
        <p className="hint">
          If you discard, these changes are lost. Saved changes are encrypted in this browser.
        </p>
        {error && (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        )}
        <div className="actions doc-modal-actions">
          <button type="button" className="btn btn-primary" onClick={onSave} disabled={saving}>
            {saving ? "Saving…" : "Save changes"}
          </button>
          <button type="button" className="btn btn-ghost" onClick={onDiscard} disabled={saving}>
            Discard changes
          </button>
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={saving}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
