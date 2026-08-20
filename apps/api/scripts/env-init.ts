import path from "node:path";
import { initializeEnvFile } from "../src/config/envInit.js";
import { projectRoot } from "../src/config/envLoader.js";

const envPath = path.join(projectRoot, ".env");
const examplePath = path.join(projectRoot, ".env.example");
const result = initializeEnvFile(envPath, examplePath);

if (result.created) {
  console.log(`Created ${result.envPath} from ${result.examplePath}. Fill in real values before starting OAuth.`);
} else {
  console.log(`Skipped env initialization because ${result.envPath} already exists. Existing .env was not modified.`);
}
