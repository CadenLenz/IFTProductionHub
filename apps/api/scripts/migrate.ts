import fs from "node:fs";
import { env } from "../src/config/env.js";
import { assertProductionDataDirSafe } from "../src/services/productionConfig.js";
import { getDb } from "../src/db/database.js";

assertProductionDataDirSafe();
fs.mkdirSync(env.dataDir, { recursive: true });
fs.mkdirSync(env.publishedDir, { recursive: true });
getDb().pragma("optimize");
console.log(`Database migrated at ${env.databasePath}`);
