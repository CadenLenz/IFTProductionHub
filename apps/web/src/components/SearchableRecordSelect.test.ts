import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SEARCH_RESULT_LIMIT, filterSearchableRecords } from "./SearchableRecordSelect";

const records = Array.from({ length: 500 }, (_unused, index) => ({ id: String(index), name: `MWI ${index}` }));

test("searchable record filtering is case-insensitive and never renders the full long list", () => {
  assert.equal(filterSearchableRecords(records, "", (record) => record.name).length, DEFAULT_SEARCH_RESULT_LIMIT);
  assert.deepEqual(filterSearchableRecords(records, "mWi 499", (record) => record.name), [{ id: "499", name: "MWI 499" }]);
});

test("searchable record filtering reports an empty result and respects a custom cap", () => {
  assert.deepEqual(filterSearchableRecords(records, "not present", (record) => record.name), []);
  assert.equal(filterSearchableRecords(records, "MWI", (record) => record.name, 10).length, 10);
});
