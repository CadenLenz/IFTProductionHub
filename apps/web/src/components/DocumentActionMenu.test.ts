import assert from "node:assert/strict";
import test from "node:test";
import type { DropdownMenuSection } from "@astryxdesign/core/DropdownMenu";
import { buildDocumentActionSections } from "./DocumentActionMenu";

test("document action menu groups callbacks and preserves disabled actions", () => {
  let opened = false;
  let archived = false;
  const sections = buildDocumentActionSections({
    document: [{ label: "Open", onClick: () => { opened = true; } }],
    publishing: [{ label: "Publish", isDisabled: true }],
    manage: [{ label: "Archive", onClick: () => { archived = true; } }]
  });

  const [documentSection, publishingSection, manageSection] = sections as DropdownMenuSection[];
  assert.deepEqual(sections.map((section) => "type" in section && section.type === "section" ? section.title : ""), ["Document", "Publishing", "Manage"]);
  documentSection.items[0].onClick?.();
  manageSection.items[0].onClick?.();
  assert.equal(opened, true);
  assert.equal(archived, true);
  assert.equal(publishingSection.items[0].isDisabled, true);
});

test("document action menu omits empty sections", () => {
  assert.deepEqual(buildDocumentActionSections({ document: [{ label: "Open" }], publishing: [], manage: [] }).length, 1);
});
