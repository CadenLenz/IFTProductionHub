import assert from "node:assert/strict";
import test from "node:test";
import { timeAssemblyDetailHref, timeAssemblyIdFromPath, timeDashboardFiltersFromUrl, timeDashboardHref } from "./timeDashboardRoute";

const id = "11111111-1111-4111-8111-111111111111";

test("View More uses a durable stable-ID route that survives direct navigation", () => {
  const href = timeAssemblyDetailHref(id, { range: "30d", assemblyId: "", teamId: "team", employeeId: "", laborType: "all" }, {
    from: "2026-07-01T00:00:00.000Z",
    to: "2026-08-01T00:00:00.000Z"
  });
  const parsed = new URL(href, "https://mwi.example.test");
  assert.equal(timeAssemblyIdFromPath(parsed.pathname), id);
  assert.equal(parsed.searchParams.get("range"), "30d");
  assert.equal(parsed.searchParams.get("from"), "2026-07-01T00:00:00.000Z");
  assert.equal(parsed.searchParams.get("teamId"), "team");
  assert.equal(timeAssemblyIdFromPath("/engineering?tab=time"), null);
});

test("dashboard filters have safe defaults and a persistent back URL", () => {
  const filters = timeDashboardFiltersFromUrl("?tab=time&range=7d&laborType=ipqc&assemblyId=assembly&employeeId=employee");
  assert.deepEqual(filters, { range: "7d", assemblyId: "assembly", teamId: "", employeeId: "employee", laborType: "ipqc" });
  assert.equal(timeDashboardHref(filters), "/engineering?tab=time&range=7d&laborType=ipqc&assemblyId=assembly&employeeId=employee");
  assert.equal(timeDashboardFiltersFromUrl("?range=invalid&laborType=invalid").range, "90d");
});
