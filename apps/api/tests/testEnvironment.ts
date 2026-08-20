import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const isolatedDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-api-test-suite-"));
process.env.NODE_ENV = "test";
process.env.APP_ENV = "test";
process.env.MWI_DATA_DIR = isolatedDataRoot;
process.env.DATABASE_URL = path.join(isolatedDataRoot, "work_instructions.sqlite");
