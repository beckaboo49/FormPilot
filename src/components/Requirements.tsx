import { useState } from "react";
import { evidenceFor, requirementStatus } from "../lib/compliance";
import {
  CATEGORIES,
  type Category,
  type Evidence,
  type Requirement,
  type RequirementInput,
  type StatusFilter,
} from "../types";
import StatusPill from "./StatusPill";

interface Props {
  requirements: Requirement[];
  evidence: Evidence[];
  statusFilter: StatusFilter;
  onStatusFilterChange: (filter: StatusFilter) => void;
  onAdd: (input: RequirementInput) => void;
  onUpdate: (id: string, input: RequirementInput) => void;
  onDelete: (id: string) => void | Promise<void>;
}

const STATUS_FILTER_LABELS: Record<StatusFilter, string> = {
  All: "All requirements",
  Complete: "Completed requirements",
  Missing: "Missing evidence",
  Expired: "Expired evidence",
};

function emptyInput(): RequirementInput {
  return { title: "", category: "Health & Safety", description: "" };
}

export default function Requirements({
  requirements,
  evidence,
  statusFilter,
  onStatusFilterChange,
  onAdd,
  onUpdate,
  onDelete,
}: Props) {
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [values, setValues] = useState<RequirementInput>(emptyInput);
  const [filter, setFilter] = useState<"All" | Category>("All");

  const visible = requirements.filter(
    (item) =>
      (filter === "All" || item.category === filter) &&
      (statusFilter === "All" || requirementStatus(item.id, evidence) === statusFilter),
  );

  const filterParts: string[] = [];
  if (statusFilter !== "All") filterParts.push(STATUS_FILTER_LABELS[statusFilter]);
  if (filter !== "All") filterParts.push(filter);
  const hasFilter = filterParts.length > 0;

  function clearFilters() {
    onStatusFilterChange("All");
    setFilter("All");
  }

  function openAdd() {
    setEditingId(null);
    setValues(emptyInput());
    setFormOpen(true);
  }

  function openEdit(requirement: Requirement) {
    setEditingId(requirement.id);
    setValues({
      title: requirement.title,
      category: requirement.category,
      description: requirement.description,
    });
    setFormOpen(true);
  }

  function closeForm() {
    setFormOpen(false);
    setEditingId(null);
    setValues(emptyInput());
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const title = values.title.trim();
    if (!title) return;
    const input: RequirementInput = {
      title,
      category: values.category,
      description: values.description.trim(),
    };
    if (editingId) {
      onUpdate(editingId, input);
    } else {
      onAdd(input);
    }
    closeForm();
  }

  return (
    <div className="stack">
      <div className="toolbar">
        <label className="inline-field">
          <span>Category</span>
          <select value={filter} onChange={(event) => setFilter(event.target.value as "All" | Category)}>
            <option value="All">All categories</option>
            {CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn-primary" onClick={openAdd}>
          Add requirement
        </button>
      </div>

      {formOpen && (
        <form className="panel form-panel" onSubmit={submit}>
          <h2 className="panel-title">{editingId ? "Edit requirement" : "New requirement"}</h2>
          <div className="form-grid">
            <div className="field field-wide">
              <label htmlFor="req-title">Requirement</label>
              <input
                id="req-title"
                value={values.title}
                onChange={(event) => setValues({ ...values, title: event.target.value })}
                placeholder="For example: Keep a current fire risk assessment"
                required
              />
            </div>
            <div className="field">
              <label htmlFor="req-category">Category</label>
              <select
                id="req-category"
                value={values.category}
                onChange={(event) => setValues({ ...values, category: event.target.value as Category })}
              >
                {CATEGORIES.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
            </div>
            <div className="field field-wide">
              <label htmlFor="req-description">Description</label>
              <textarea
                id="req-description"
                rows={3}
                value={values.description}
                onChange={(event) => setValues({ ...values, description: event.target.value })}
                placeholder="What does this requirement ask the business to do?"
              />
            </div>
          </div>
          <div className="actions">
            <button type="submit" className="btn btn-primary">
              {editingId ? "Save changes" : "Add requirement"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={closeForm}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {hasFilter && (
        <div className="filter-banner" role="status">
          <p className="filter-banner-text">
            <span className="filter-banner-label">Filter:</span> {filterParts.join(" · ")}{" "}
            <span className="filter-banner-count">
              {visible.length} of {requirements.length} requirements
            </span>
          </p>
          <button type="button" className="btn btn-ghost btn-small" onClick={clearFilters}>
            Clear filter
          </button>
        </div>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Requirement list</h2>
          <span className="panel-meta">
            {visible.length} of {requirements.length}
          </span>
        </div>

        {visible.length === 0 ? (
          <p className="empty">
            {hasFilter
              ? "No requirements match this filter. Clear the filter to see the full list."
              : "No requirements in this category yet. Add a requirement to start tracking its evidence."}
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Requirement</th>
                  <th>Category</th>
                  <th>Evidence</th>
                  <th>Status</th>
                  <th className="col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((requirement) => {
                  const count = evidenceFor(requirement.id, evidence).length;
                  return (
                    <tr key={requirement.id}>
                      <td>
                        <p className="cell-title">{requirement.title}</p>
                        {requirement.description && <p className="cell-sub">{requirement.description}</p>}
                      </td>
                      <td>
                        <span className="tag">{requirement.category}</span>
                      </td>
                      <td>{count === 0 ? "None" : `${count} record${count === 1 ? "" : "s"}`}</td>
                      <td>
                        <StatusPill status={requirementStatus(requirement.id, evidence)} />
                      </td>
                      <td className="col-actions">
                        <div className="row-actions">
                          <button type="button" className="btn-link" onClick={() => openEdit(requirement)}>
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn-link danger"
                            onClick={() => void onDelete(requirement.id)}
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
