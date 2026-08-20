import test from "node:test";
import assert from "node:assert/strict";
import { formatDate, formatDateTime } from "./dateFormat";

test("shared date formatting uses compact M/DD/YY output", () => {
  const value = new Date(2026, 0, 5, 14, 14);
  assert.equal(formatDate(value), "1/05/26");
  assert.equal(formatDateTime(value), "1/05/26 2:14 PM");
});
