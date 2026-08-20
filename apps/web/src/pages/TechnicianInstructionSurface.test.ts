import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = readFileSync(resolve("src/pages/TechnicianStation.tsx"), "utf8");
const pdfViewerSource = readFileSync(resolve("src/components/PdfInstructionViewer.tsx"), "utf8");
const styles = readFileSync(resolve("src/styles.css"), "utf8");

test("assembly instruction search lives in the Technician Dashboard workspace", () => {
  assert.equal(source.match(/<h1>Technician Dashboard<\/h1>/g)?.length, 1);
  assert.match(source, /<MuiTab value="work" label="Work Instructions" \/>/);
  assert.match(source, /<TextField[\s\S]*label="Search work instructions"[\s\S]*placeholder="Search by assembly number, instruction name, or work order number"/);
  assert.match(source, /<Button type="submit"[\s\S]*Search/);
  assert.match(source, /query\.trim\(\) &&[\s\S]*>Clear<\/Button>/);
});

test("search submits on Enter, renders results below, and preserves exact assembly navigation", () => {
  assert.match(source, /<form[\s\S]*onSubmit=[\s\S]*performInstructionSearch/);
  assert.match(source, /onKeyDown=[\s\S]*event\.key !== "Enter"[\s\S]*performInstructionSearch/);
  assert.match(source, /instructionSearchResults\.map[\s\S]*>Open Instruction</);
  assert.match(source, /result\.jobId &&[\s\S]*>Open Job<\/Button>/);
  assert.match(source, /instructionViewerHref\(result\.assemblyNumber, returnOrigin\)/);
});

test("QC and IPQC actions are visible only through owner eligibility", () => {
  assert.match(source, /technicianJobActionState/);
  assert.match(source, />Submit to IPQC<\/Button>/);
  assert.match(source, />Submit to QC<\/Button>/);
  assert.match(styles, /\.technician-instruction-search-form/);
  assert.match(styles, /\.technician-instruction-search-results/);
});

test("acknowledgements use read confirmation after the document instead of signatures", () => {
  assert.match(source, /"I Have Read This"/);
  assert.ok(source.indexOf("</Document>") < source.indexOf("I Have Read This"));
  assert.doesNotMatch(source, /Sign Document|Review and Sign|Submit Signature|Type Your Full Name/);
  assert.match(source, /api\.confirmAcknowledgementRead/);
});

test("fullscreen instruction viewing has an internal vertical scroll area", () => {
  assert.match(pdfViewerSource, /"&:fullscreen"[\s\S]*height: "100dvh"[\s\S]*overflowY: "auto"/);
});
