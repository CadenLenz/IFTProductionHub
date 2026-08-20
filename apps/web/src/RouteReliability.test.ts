import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isRouteChunkLoadError } from "./components/lazyRoute";
import { ManageUsers } from "./pages/ManageUsers";
import { ProductionWorkflow, productionJobTeams, searchProductionJobs } from "./pages/ProductionWorkflow";
import { normalizeProductionJob, normalizeUserAccount } from "./services/api";
import type { AuthSession, ProductionJob, UserAccount } from "./types/domain";

const user = { id: "admin", displayName: "Admin", email: "admin@example.test", role: "administrator", accountType: "google_oauth", owner: true, active: true, mustChangePin: false, lastLoginAt: null, createdAt: "2026-08-16T00:00:00.000Z" } as UserAccount;
const job = { id: "job", assemblyNumber: "ASM-1", instructionName: "Assembly", status: "AVAILABLE", workOrderNumber: "WO-1" } as ProductionJob;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

test("Users and Production route modules render their empty initial state", () => {
  const session = { authenticated: true, locked: false, mustChangePin: false, user: normalizeUserAccount(user) } as AuthSession;
  assert.ok(renderToStaticMarkup(React.createElement(ManageUsers)).length > 0);
  assert.ok(renderToStaticMarkup(React.createElement(ProductionWorkflow, { session, view: "dashboard" })).length > 0);
});

test("legacy user and production records without teams normalize to safe empty arrays", () => {
  assert.deepEqual(normalizeUserAccount(user).teams, []);
  assert.deepEqual(normalizeProductionJob(job).teams, []);
  assert.deepEqual(productionJobTeams(job), []);
  assert.deepEqual(searchProductionJobs([job], "assembly"), [job]);
});

test("route chunk failures are distinguished from render failures", () => {
  assert.equal(isRouteChunkLoadError(new TypeError("Failed to fetch dynamically imported module")), true);
  assert.equal(isRouteChunkLoadError(new Error("Loading chunk 42 failed")), true);
  assert.equal(isRouteChunkLoadError(new Error("Cannot read properties of undefined")), false);
});
