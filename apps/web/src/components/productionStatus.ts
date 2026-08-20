import type { ProductionJobStatus } from "../types/domain";

export type ProductionStatusTone = "neutral" | "danger" | "blue" | "green" | "orange" | "purple";

export function productionStatusTone(status: ProductionJobStatus): ProductionStatusTone {
  if (status === "COMPLETE") return "green";
  if (status === "QC_FAILED" || status === "CANCELLED") return "danger";
  if (status === "IN_PROGRESS" || status === "PAUSED") return "blue";
  if (status === "AWAITING_QC") return "orange";
  if (status === "ASSIGNED" || status === "AVAILABLE") return "purple";
  return "neutral";
}
