import type { Status } from "../types";

const CLASS: Record<Status, string> = {
  Complete: "pill pill-complete",
  Missing: "pill pill-missing",
  Expired: "pill pill-expired",
};

export default function StatusPill({ status }: { status: Status }) {
  return <span className={CLASS[status]}>{status}</span>;
}
