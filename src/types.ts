export const CATEGORIES = [
  "Health & Safety",
  "Finance",
  "Data Privacy",
  "Employment",
  "Environment",
  "Insurance",
] as const;

export type Category = (typeof CATEGORIES)[number];

export type Status = "Complete" | "Missing" | "Expired";

export type StatusFilter = "All" | Status;

export interface Requirement {
  id: string;
  title: string;
  category: Category;
  description: string;
}

export type RequirementInput = Omit<Requirement, "id">;

export interface Evidence {
  id: string;
  requirementId: string;
  documentName: string;
  description: string;
  recordedDate: string;
  expirationDate: string;
}

export type EvidenceInput = Omit<Evidence, "id">;

export interface Store {
  requirements: Requirement[];
  evidence: Evidence[];
}
