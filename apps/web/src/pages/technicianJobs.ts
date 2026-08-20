import type { JobSession } from "../types/domain";

export function technicianJobGroups(jobs: JobSession[]) {
  return [
    { title: "In Progress", jobs: jobs.filter((job) => job.status === "active") },
    { title: "Paused", jobs: jobs.filter((job) => job.status === "paused") },
    { title: "Completed", jobs: jobs.filter((job) => job.status === "completed") }
  ];
}

export function technicianJobTabLabels() {
  return technicianJobGroups([]).map((group) => group.title);
}
