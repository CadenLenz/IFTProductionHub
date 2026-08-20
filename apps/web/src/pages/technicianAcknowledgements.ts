import type { AcknowledgementAssignment } from "../types/domain";

export function technicianAcknowledgementHref(assignmentId: string) {
  return `/technician?tab=acknowledgements&assignment=${encodeURIComponent(assignmentId)}`;
}

export function splitTechnicianAcknowledgements(documents: AcknowledgementAssignment[]) {
  return {
    pending: documents
      .filter((document) => document.status !== "signed")
      .sort((left, right) => new Date(left.assignedAt).getTime() - new Date(right.assignedAt).getTime()),
    acknowledged: documents
      .filter((document) => document.status === "signed")
      .sort((left, right) => new Date(right.signedAt ?? right.assignedAt).getTime() - new Date(left.signedAt ?? left.assignedAt).getTime())
  };
}

export function technicianAcknowledgementStatusLabel(status: AcknowledgementAssignment["status"]) {
  if (status === "not_viewed") return "Not viewed";
  if (status === "viewed") return "Ready to confirm";
  return "Read";
}
