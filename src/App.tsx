import { useEffect, useRef, useState } from "react";
import Dashboard from "./components/Dashboard";
import EvidenceSection from "./components/EvidenceSection";
import Report from "./components/Report";
import Requirements from "./components/Requirements";
import { makeId } from "./lib/compliance";
import { deleteDrafts } from "./lib/documents/drafts";
import { deleteDocuments, migratePlaintextDocuments } from "./lib/documents/store";
import { loadState, saveState } from "./lib/storage";
import type { EvidenceInput, RequirementInput, StatusFilter, Store } from "./types";

type Tab = "dashboard" | "requirements" | "evidence" | "report";

const TABS: { id: Tab; label: string; title: string; subtitle: string }[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    title: "Compliance dashboard",
    subtitle: "A summary of your requirements and the evidence you hold.",
  },
  {
    id: "requirements",
    label: "Requirements",
    title: "Requirements",
    subtitle: "Add, edit and group the rules your business must meet.",
  },
  {
    id: "evidence",
    label: "Evidence",
    title: "Evidence",
    subtitle: "Record the documents that prove each requirement is met.",
  },
  {
    id: "report",
    label: "Report",
    title: "Compliance report",
    subtitle: "The current status and the items still outstanding.",
  },
];

export default function App() {
  const [store, setStore] = useState<Store>(() => loadState());
  const [tab, setTab] = useState<Tab>("dashboard");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("All");
  const [storageMigrationError, setStorageMigrationError] = useState("");
  const [deleteError, setDeleteError] = useState("");
  const deletingTargetsRef = useRef(new Set<string>());
  const leaveGuardRef = useRef<((next: () => void) => void) | null>(null);

  useEffect(() => {
    saveState(store);
  }, [store]);

  useEffect(() => {
    let cancelled = false;
    migratePlaintextDocuments().catch((error: unknown) => {
      if (cancelled) return;
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Some saved PDFs could not be protected in this browser. They were kept unchanged.";
      setStorageMigrationError(message);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const active = TABS.find((item) => item.id === tab) ?? TABS[0];

  function goToTab(id: Tab) {
    if (id === tab) return;
    const navigate = () => {
      setTab(id);
      if (id === "requirements") setStatusFilter("All");
    };
    if (leaveGuardRef.current) leaveGuardRef.current(navigate);
    else navigate();
  }

  function showRequirements(filter: StatusFilter) {
    setStatusFilter(filter);
    setTab("requirements");
  }

  function addRequirement(input: RequirementInput) {
    setStore((prev) => ({
      ...prev,
      requirements: [...prev.requirements, { ...input, id: makeId() }],
    }));
  }

  function updateRequirement(id: string, input: RequirementInput) {
    setStore((prev) => ({
      ...prev,
      requirements: prev.requirements.map((item) => (item.id === id ? { ...item, ...input } : item)),
    }));
  }

  async function deleteRequirement(id: string) {
    const target = `requirement:${id}`;
    if (deletingTargetsRef.current.has(target)) return;
    const count = store.evidence.filter((item) => item.requirementId === id).length;
    const message =
      count > 0
        ? `Delete this requirement and its ${count} evidence record${count === 1 ? "" : "s"}?`
        : "Delete this requirement?";
    if (!window.confirm(message)) return;
    const docIds = store.evidence
      .filter((item) => item.requirementId === id)
      .map((item) => item.id);
    deletingTargetsRef.current.add(target);
    setDeleteError("");
    try {
      const results = await Promise.allSettled([
        deleteDocuments(docIds),
        deleteDrafts(docIds),
      ]);
      if (results.some((result) => result.status === "rejected")) {
        setDeleteError(
          "Could not delete this requirement because its saved PDF or draft data could not be removed from this browser. The requirement and its evidence are still shown. Check browser storage access and try again.",
        );
        return;
      }
      setStore((prev) => ({
        requirements: prev.requirements.filter((item) => item.id !== id),
        evidence: prev.evidence.filter((item) => item.requirementId !== id),
      }));
    } finally {
      deletingTargetsRef.current.delete(target);
    }
  }

  function addEvidence(input: EvidenceInput) {
    setStore((prev) => ({ ...prev, evidence: [...prev.evidence, { ...input, id: makeId() }] }));
  }

  function updateEvidence(id: string, input: EvidenceInput) {
    setStore((prev) => ({
      ...prev,
      evidence: prev.evidence.map((item) => (item.id === id ? { ...item, ...input } : item)),
    }));
  }

  async function deleteEvidence(id: string) {
    const target = `evidence:${id}`;
    if (deletingTargetsRef.current.has(target)) return;
    if (!window.confirm("Delete this evidence record?")) return;
    deletingTargetsRef.current.add(target);
    setDeleteError("");
    try {
      const results = await Promise.allSettled([
        deleteDocuments([id]),
        deleteDrafts([id]),
      ]);
      if (results.some((result) => result.status === "rejected")) {
        setDeleteError(
          "Could not delete this evidence record because its saved PDF or draft data could not be removed from this browser. The record is still shown. Check browser storage access and try again.",
        );
        return;
      }
      setStore((prev) => ({ ...prev, evidence: prev.evidence.filter((item) => item.id !== id) }));
    } finally {
      deletingTargetsRef.current.delete(target);
    }
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">TSA</span>
          <div>
            <p className="brand-name">The Systemic Architect</p>
            <p className="brand-sub">Compliance Evidence Collector</p>
          </div>
        </div>
        <nav className="nav" aria-label="Main sections">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={item.id === tab ? "nav-link nav-link-active" : "nav-link"}
              aria-current={item.id === tab ? "page" : undefined}
              onClick={() => goToTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <p className="sidebar-note">Sample workspace. Records are saved in this browser only.</p>
      </aside>

      <main className="main">
        <header className="page-head">
          <div>
            <h1>{active.title}</h1>
            <p className="page-sub">{active.subtitle}</p>
          </div>
        </header>

        {storageMigrationError && (
          <p className="notice notice-error" role="alert">
            {storageMigrationError}
          </p>
        )}

        {deleteError && (
          <p className="notice notice-error" role="alert">
            {deleteError}
          </p>
        )}

        {tab === "dashboard" && (
          <Dashboard
            requirements={store.requirements}
            evidence={store.evidence}
            onSelect={showRequirements}
          />
        )}
        {tab === "requirements" && (
          <Requirements
            requirements={store.requirements}
            evidence={store.evidence}
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            onAdd={addRequirement}
            onUpdate={updateRequirement}
            onDelete={deleteRequirement}
          />
        )}
        {tab === "evidence" && (
          <EvidenceSection
            requirements={store.requirements}
            evidence={store.evidence}
            onAdd={addEvidence}
            onUpdate={updateEvidence}
            onDelete={deleteEvidence}
            leaveGuardRef={leaveGuardRef}
          />
        )}
        {tab === "report" && <Report requirements={store.requirements} evidence={store.evidence} />}
      </main>
    </div>
  );
}
