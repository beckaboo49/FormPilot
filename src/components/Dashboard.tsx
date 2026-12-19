import { summarize } from "../lib/compliance";
import type { Evidence, Requirement, StatusFilter } from "../types";
import StatusPill from "./StatusPill";

interface Props {
  requirements: Requirement[];
  evidence: Evidence[];
  onSelect: (filter: StatusFilter) => void;
}

export default function Dashboard({ requirements, evidence, onSelect }: Props) {
  const summary = summarize(requirements, evidence);
  const coverage = summary.total === 0 ? 0 : Math.round((summary.complete / summary.total) * 100);

  const cards: { label: string; value: number; tone: string; note: string; filter: StatusFilter }[] = [
    {
      label: "Total requirements",
      value: summary.total,
      tone: "navy",
      note: "All requirements in this workspace",
      filter: "All",
    },
    {
      label: "Completed requirements",
      value: summary.complete,
      tone: "sage",
      note: "Evidence recorded and in date",
      filter: "Complete",
    },
    {
      label: "Missing evidence",
      value: summary.missing,
      tone: "denim",
      note: "No evidence recorded yet",
      filter: "Missing",
    },
    {
      label: "Expired evidence",
      value: summary.expired,
      tone: "honey",
      note: "Evidence past its expiration date",
      filter: "Expired",
    },
  ];

  return (
    <div className="stack">
      <div className="stat-grid">
        {cards.map((card) => (
          <button
            type="button"
            className={`stat-card stat-${card.tone}`}
            key={card.label}
            onClick={() => onSelect(card.filter)}
          >
            <span className="stat-label">{card.label}</span>
            <span className="stat-value">{card.value}</span>
            <span className="stat-note">{card.note}</span>
          </button>
        ))}
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Evidence coverage</h2>
          <span className="panel-meta">{coverage}% of requirements complete</span>
        </div>
        <div className="progress" role="img" aria-label={`${coverage} percent of requirements complete`}>
          <div className="progress-fill" style={{ width: `${coverage}%` }} />
        </div>
        <p className="panel-note">
          {summary.missing + summary.expired === 0
            ? "Every requirement has valid evidence. Check the report before an audit."
            : `${summary.missing + summary.expired} requirement${
                summary.missing + summary.expired === 1 ? "" : "s"
              } need your attention. Open the report to see each item.`}
        </p>
      </section>

      <section className="panel">
        <h2 className="panel-title">How status is set</h2>
        <ul className="legend">
          <li>
            <StatusPill status="Complete" />
            <span>Evidence is recorded for the requirement and none of it has expired.</span>
          </li>
          <li>
            <StatusPill status="Missing" />
            <span>No evidence is recorded for the requirement.</span>
          </li>
          <li>
            <StatusPill status="Expired" />
            <span>At least one evidence record is past its expiration date.</span>
          </li>
        </ul>
      </section>
    </div>
  );
}
