import { evidenceFor, formatDate, requirementStatus, summarize, todayISO } from "../lib/compliance";
import type { Evidence, Requirement } from "../types";
import StatusPill from "./StatusPill";

interface Props {
  requirements: Requirement[];
  evidence: Evidence[];
}

export default function Report({ requirements, evidence }: Props) {
  const summary = summarize(requirements, evidence);
  const coverage = summary.total === 0 ? 0 : Math.round((summary.complete / summary.total) * 100);

  const rows = requirements.map((requirement) => ({
    requirement,
    status: requirementStatus(requirement.id, evidence),
    count: evidenceFor(requirement.id, evidence).length,
  }));

  const outstanding = rows.filter((row) => row.status !== "Complete");
  const expired = rows.filter((row) => row.status === "Expired");
  const missing = rows.filter((row) => row.status === "Missing");

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Compliance summary</h2>
          <span className="panel-meta">As of {formatDate(todayISO())}</span>
        </div>
        <div className="report-stats">
          <div>
            <p className="stat-label">Compliance rate</p>
            <p className="stat-value">{coverage}%</p>
            <p className="stat-note">
              {summary.complete} of {summary.total} requirements complete
            </p>
          </div>
          <div>
            <p className="stat-label">Outstanding items</p>
            <p className="stat-value">{outstanding.length}</p>
            <p className="stat-note">
              {missing.length} missing, {expired.length} expired
            </p>
          </div>
        </div>
        <p className="panel-note">
          {outstanding.length === 0
            ? "All requirements are complete. Keep the evidence up to date before each renewal date."
            : "Resolve the items below before an audit or a customer review. Complete items are not listed."}
        </p>
      </section>

      <section className="panel">
        <h2 className="panel-title">Outstanding items</h2>
        {outstanding.length === 0 ? (
          <p className="empty">No outstanding items. Every requirement has valid evidence.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Requirement</th>
                  <th>Category</th>
                  <th>Status</th>
                  <th>Action needed</th>
                </tr>
              </thead>
              <tbody>
                {outstanding.map((row) => (
                  <tr key={row.requirement.id}>
                    <td>
                      <p className="cell-title">{row.requirement.title}</p>
                      <p className="cell-sub">
                        {row.count === 0 ? "No evidence" : `${row.count} evidence record${row.count === 1 ? "" : "s"}`}
                      </p>
                    </td>
                    <td>
                      <span className="tag">{row.requirement.category}</span>
                    </td>
                    <td>
                      <StatusPill status={row.status} />
                    </td>
                    <td>
                      {row.status === "Expired"
                        ? "Renew the document and record the new expiration date."
                        : "Record evidence for this requirement."}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <h2 className="panel-title">All requirements</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Requirement</th>
                <th>Category</th>
                <th>Evidence</th>
                <th>Latest expiration</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const items = evidenceFor(row.requirement.id, evidence);
                const dates = items
                  .map((item) => item.expirationDate)
                  .filter(Boolean)
                  .sort();
                const latest = dates.length > 0 ? dates[dates.length - 1] : "";
                return (
                  <tr key={row.requirement.id}>
                    <td>{row.requirement.title}</td>
                    <td>{row.requirement.category}</td>
                    <td>
                      {row.count === 0 ? "None" : `${row.count} record${row.count === 1 ? "" : "s"}`}
                    </td>
                    <td>{latest ? formatDate(latest) : "—"}</td>
                    <td>
                      <StatusPill status={row.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
