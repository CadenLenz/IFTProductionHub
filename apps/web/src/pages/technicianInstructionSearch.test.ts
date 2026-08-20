import assert from "node:assert/strict";
import test from "node:test";
import {
  canExecuteTechnicianWorkflow,
  instructionOriginFromSearch,
  instructionReturnHref,
  instructionReturnLabel,
  instructionViewerHref,
  searchTechnicianInstructions
} from "./technicianInstructionSearch";

test("instruction search calls the exact backend contract and preserves assembly, title, and work order", async () => {
  let requestedUrl = "";
  const results = await searchTechnicianInstructions(" housing / 42 ", "/api", async (input) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify({ data: [{ assemblyNumber: "ASM-42", title: "Housing Build", workOrderNumber: "WO-9001" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  });
  assert.equal(requestedUrl, "/api/technician/instructions/search?search=housing%20%2F%2042");
  assert.deepEqual(results, [{ id: "ASM-42", label: "ASM-42 - Housing Build", assemblyNumber: "ASM-42", title: "Housing Build", workOrderNumber: "WO-9001", jobId: null }]);
});

test("instruction search surfaces structured backend errors", async () => {
  await assert.rejects(
    () => searchTechnicianInstructions("missing", "/api", async () => new Response(JSON.stringify({ error: "Search unavailable." }), { status: 503 })),
    /Search unavailable\./
  );
});

test("production-origin viewer links return to the authenticated production shell", () => {
  assert.equal(instructionOriginFromSearch("?from=production"), "production");
  assert.equal(instructionOriginFromSearch("?from=other"), null);
  assert.equal(instructionViewerHref("ASM / 42", "production"), "/instructions/ASM%20%2F%2042?from=production");
  assert.equal(instructionReturnHref("production"), "/production");
  assert.equal(instructionReturnHref(null), "/");
  assert.equal(instructionReturnLabel("production"), "Return to Production");
  assert.equal(instructionReturnLabel(null), "Return To Search Library");
});

test("production managers have read-only MWI access while technician roles retain execution actions", () => {
  assert.equal(canExecuteTechnicianWorkflow("technician"), true);
  assert.equal(canExecuteTechnicianWorkflow("core_technician"), true);
  assert.equal(canExecuteTechnicianWorkflow("production_manager"), false);
  assert.equal(canExecuteTechnicianWorkflow("administrator"), false);
  assert.equal(canExecuteTechnicianWorkflow(undefined), false);
});
