import { sampleEvidence, sampleRequirements } from "../data/sampleData";
import type { Store } from "../types";

const STORAGE_KEY = "tsa-compliance-evidence-v1";

function sampleStore(): Store {
  return {
    requirements: sampleRequirements.map((item) => ({ ...item })),
    evidence: sampleEvidence.map((item) => ({ ...item })),
  };
}

export function loadState(): Store {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return sampleStore();
    const parsed = JSON.parse(raw) as Partial<Store> | null;
    if (!parsed || !Array.isArray(parsed.requirements) || !Array.isArray(parsed.evidence)) {
      return sampleStore();
    }
    return { requirements: parsed.requirements, evidence: parsed.evidence };
  } catch {
    return sampleStore();
  }
}

export function saveState(store: Store): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Storage can be blocked in a private window. The app still works in memory.
  }
}
