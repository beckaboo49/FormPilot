import type { Evidence, Requirement } from "../types";

function daysFromToday(offset: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export const sampleRequirements: Requirement[] = [
  {
    id: "req-1",
    title: "Keep a written health and safety policy",
    category: "Health & Safety",
    description:
      "A current written policy that states how the business protects staff and visitors. Review it each year.",
  },
  {
    id: "req-2",
    title: "Hold a current public liability insurance certificate",
    category: "Insurance",
    description:
      "Certificate of cover for third-party injury or property damage. The certificate must show today's date within the policy period.",
  },
  {
    id: "req-3",
    title: "Complete an annual fire risk assessment",
    category: "Health & Safety",
    description:
      "A documented assessment of fire hazards, escape routes and equipment checks for the premises.",
  },
  {
    id: "req-4",
    title: "Register with the data protection authority",
    category: "Data Privacy",
    description:
      "Registration or exemption record for processing personal data, such as customer and staff records.",
  },
  {
    id: "req-5",
    title: "Keep right-to-work records for every employee",
    category: "Employment",
    description:
      "Copies of documents that show each employee may work in the country, kept for the required period.",
  },
  {
    id: "req-6",
    title: "Record waste disposal receipts each quarter",
    category: "Environment",
    description:
      "Receipts from a licensed waste carrier for each collection, with the date and the type of waste shown.",
  },
  {
    id: "req-7",
    title: "File payroll tax returns for each quarter",
    category: "Finance",
    description:
      "Submitted payroll tax returns and payment confirmations, kept for the current tax year.",
  },
];

export const sampleEvidence: Evidence[] = [
  {
    id: "ev-1",
    requirementId: "req-1",
    documentName: "Health and Safety Policy v3.pdf",
    description: "Signed policy, reviewed and approved by the owner.",
    recordedDate: daysFromToday(-200),
    expirationDate: daysFromToday(165),
  },
  {
    id: "ev-2",
    requirementId: "req-2",
    documentName: "Public Liability Certificate 2026.pdf",
    description: "Certificate from the insurer. Cover limit is 5 million.",
    recordedDate: daysFromToday(-40),
    expirationDate: daysFromToday(325),
  },
  {
    id: "ev-3",
    requirementId: "req-3",
    documentName: "Fire Risk Assessment 2025.pdf",
    description: "Assessment by an external assessor. The renewal date has passed.",
    recordedDate: daysFromToday(-400),
    expirationDate: daysFromToday(-35),
  },
  {
    id: "ev-4",
    requirementId: "req-5",
    documentName: "Right to Work Records Index.pdf",
    description: "Index of employee files with check dates and reviewer names.",
    recordedDate: daysFromToday(-90),
    expirationDate: daysFromToday(275),
  },
  {
    id: "ev-5",
    requirementId: "req-7",
    documentName: "Q3 Payroll Tax Return.pdf",
    description: "Submitted return with the payment confirmation attached.",
    recordedDate: daysFromToday(-100),
    expirationDate: daysFromToday(20),
  },
];
