import assert from "node:assert/strict";
import test from "node:test";
import type { Instruction } from "../types/domain";
import { filterInstructionOptions, instructionOptionLabel, instructionSearchText } from "./InstructionAutocomplete";

function instruction(id: string, assemblyNumber: string, title: string): Instruction {
  return {
    id,
    partNumber: assemblyNumber,
    assemblyNumber,
    title,
    jobType: "Assembly",
    requiresIpqc: false,
    workOrderPattern: "",
    description: null,
    sourceProvider: "pdf",
    sourceDocumentId: null,
    sourceDocumentUrl: null,
    formalRevision: "A",
    currentPublicationId: null,
    lastPublishedAt: null,
    publishedPdfUrl: null,
    status: "published",
    archivedAt: null,
    createdAt: "2026-08-05T00:00:00.000Z",
    updatedAt: "2026-08-05T00:00:00.000Z",
  };
}

const options = [
  instruction("1", "DEMO-1001", "Wing Bracket Assembly"),
  instruction("2", "DEMO-2002", "Battery Tray Installation")
];

test("instruction option labels identify both assembly and MWI name", () => {
  assert.equal(instructionOptionLabel(options[0]), "DEMO-1001 - Wing Bracket Assembly");
});

test("shared instruction picker searches assembly number and MWI name case-insensitively", () => {
  assert.deepEqual(filterInstructionOptions(options, "1001").map((item) => item.id), ["1"]);
  assert.deepEqual(filterInstructionOptions(options, "battery tray").map((item) => item.id), ["2"]);
  assert.deepEqual(filterInstructionOptions(options, "  WING  ").map((item) => item.id), ["1"]);
  assert.deepEqual(filterInstructionOptions(options, "missing"), []);
  assert.deepEqual(filterInstructionOptions(options, ""), options);
});

test("instruction search includes other useful identifiers", () => {
  assert.match(instructionSearchText(options[0]), /DEMO-1001/);
  assert.match(instructionSearchText(options[0]), /Wing Bracket Assembly/);
});
