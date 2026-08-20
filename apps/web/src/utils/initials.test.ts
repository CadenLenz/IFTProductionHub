import test from "node:test";
import assert from "node:assert/strict";
import { displayNameInitials } from "./initials";

test("display name initials use first and last names and handle single names", () => {
  assert.equal(displayNameInitials("Caden Lenz"), "CL");
  assert.equal(displayNameInitials(" Jane Marie Smith "), "JS");
  assert.equal(displayNameInitials("Taylor"), "T");
  assert.equal(displayNameInitials("", "legacy@example.com"), "L");
});
