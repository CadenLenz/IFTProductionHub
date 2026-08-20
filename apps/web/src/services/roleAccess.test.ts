import test from "node:test";
import assert from "node:assert/strict";
import type { Role, UserAccount } from "../types/domain";
import { defaultLandingPath, effectiveRoleAccess, roleAtLeast } from "./roleAccess";

function user(role: Role): UserAccount {
  return { id: role, displayName: role, disambiguationLabel: null, email: null, role, accountType: role === "engineer" || role === "administrator" ? "google_oauth" : "technician_pin", owner: false, active: true, mustChangePin: false, lastLoginAt: null, createdAt: "", teams: [] };
}

test("cumulative role hierarchy exposes lower-ranked page sections", () => {
  assert.equal(roleAtLeast("qc", "technician"), true);
  assert.equal(roleAtLeast("engineer", "qc"), true);
  assert.equal(roleAtLeast("administrator", "engineer"), true);
  assert.equal(roleAtLeast("technician", "qc"), false);
});

test("page inheritance does not grant execution-owner impersonation", () => {
  assert.equal(effectiveRoleAccess(user("qc")).technicianPages, true);
  assert.equal(effectiveRoleAccess(user("qc")).productionDashboard, true);
  assert.equal(effectiveRoleAccess(user("qc")).productionManagement, false);
  assert.equal(effectiveRoleAccess(user("engineer")).qcPages, true);
  assert.equal(effectiveRoleAccess(user("administrator")).engineeringPages, true);
  assert.equal(effectiveRoleAccess(user("administrator")).technicianExecution, false);
  assert.equal(effectiveRoleAccess(user("administrator")).qcExecution, false);
});

test("administrator session role exposes the admin route without execution impersonation", () => {
  const access = effectiveRoleAccess(user("administrator"));
  assert.equal(access.administration, true);
  assert.equal(access.engineeringPages, true);
  assert.equal(access.technicianExecution, false);
  assert.equal(access.qcExecution, false);
  assert.equal(defaultLandingPath("administrator"), "/admin");
});
