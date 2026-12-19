import type { Evidence, Requirement, Status } from "../types";

export function todayISO(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export function isExpired(expirationDate: string, today = todayISO()): boolean {
  return Boolean(expirationDate) && expirationDate < today;
}

export function requirementStatus(
  requirementId: string,
  evidence: Evidence[],
  today = todayISO(),
): Status {
  const items = evidence.filter((item) => item.requirementId === requirementId);
  if (items.length === 0) return "Missing";
  if (items.some((item) => isExpired(item.expirationDate, today))) return "Expired";
  return "Complete";
}

export function evidenceFor(requirementId: string, evidence: Evidence[]): Evidence[] {
  return evidence.filter((item) => item.requirementId === requirementId);
}

export interface Summary {
  total: number;
  complete: number;
  missing: number;
  expired: number;
}

export function summarize(requirements: Requirement[], evidence: Evidence[]): Summary {
  const today = todayISO();
  const summary: Summary = { total: requirements.length, complete: 0, missing: 0, expired: 0 };
  for (const requirement of requirements) {
    const status = requirementStatus(requirement.id, evidence, today);
    if (status === "Complete") summary.complete += 1;
    if (status === "Missing") summary.missing += 1;
    if (status === "Expired") summary.expired += 1;
  }
  return summary;
}

export function formatDate(value: string): string {
  if (!value) return "—";
  const [year, month, day] = value.split("-");
  if (!year || !month || !day) return value;
  return `${Number(day)} ${monthName(Number(month))} ${year}`;
}

function monthName(month: number): string {
  return [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ][month - 1] ?? "";
}

export function makeId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
