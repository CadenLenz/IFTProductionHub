import type { Role, UserAccount } from "../types/domain";

const cumulativeRoleRank: Partial<Record<Role, number>> = {
  technician: 1,
  core_technician: 1,
  qc: 2,
  engineer: 3,
  administrator: 3
};

export function roleAtLeast(role: Role | undefined, minimum: "technician" | "qc" | "engineer" | "administrator") {
  return (role ? cumulativeRoleRank[role] ?? 0 : 0) >= (cumulativeRoleRank[minimum] ?? 0);
}
export function effectiveRoleAccess(user: UserAccount | null | undefined) {
  const role = user?.role;
  const engineeringManager = Boolean(user?.owner || roleAtLeast(role, "engineer"));
  return {
    technicianPages: Boolean(user && roleAtLeast(role, "technician")),
    qcPages: Boolean(user && roleAtLeast(role, "qc")),
    engineeringPages: Boolean(user && (user.owner || roleAtLeast(role, "engineer"))),
    administration: engineeringManager,
    productionDashboard: Boolean(user && (role === "technician" || role === "core_technician" || role === "qc" || role === "production_manager" || engineeringManager)),
    productionManagement: Boolean(user && (role === "production_manager" || engineeringManager)),
    technicianExecution: role === "technician" || role === "core_technician",
    qcExecution: role === "qc"
  };
}

export function defaultLandingPath(role: Role | undefined, owner = false) {
  if (owner || role === "administrator") return "/admin";
  if (role === "engineer") return "/engineering";
  if (role === "production_manager") return "/production";
  if (role === "qc") return "/qc";
  return "/technician";
}
