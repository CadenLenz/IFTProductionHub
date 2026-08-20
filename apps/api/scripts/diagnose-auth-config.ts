import { env } from "../src/config/env.js";
import { getEnvironmentLoadDiagnostics } from "../src/config/envLoader.js";
import { cloudflareAccessConfig, isConfiguredAdministrator } from "../src/services/cloudflareAccess.js";

const variableNames = [
  "OWNER_EMAIL",
  "MWI_ADMIN_EMAILS",
  "CLOUDFLARE_ACCESS_ENABLED",
  "CLOUDFLARE_ACCESS_TEAM_DOMAIN",
  "CLOUDFLARE_ACCESS_AUD"
] as const;
const diagnostics = getEnvironmentLoadDiagnostics(variableNames);
const config = cloudflareAccessConfig();
const candidate = process.argv.find((argument) => argument.startsWith("--email="))?.slice("--email=".length);
const statusByName = new Map(diagnostics.variables.map((item) => [item.name, item]));

function configured(name: typeof variableNames[number]) {
  return statusByName.get(name)?.configured ? "yes" : "no";
}

console.log(`Environment file: ${diagnostics.rootEnvPath}`);
console.log(`Loaded environment files: ${diagnostics.loadedEnvFiles.length}`);
console.log(`Cloudflare enabled: ${env.CLOUDFLARE_ACCESS_ENABLED ? "yes" : "no"}`);
console.log(`OWNER_EMAIL configured: ${configured("OWNER_EMAIL")}`);
console.log(`MWI_ADMIN_EMAILS configured: ${configured("MWI_ADMIN_EMAILS")}`);
console.log(`Cloudflare team domain configured: ${configured("CLOUDFLARE_ACCESS_TEAM_DOMAIN")}`);
console.log(`Cloudflare audience configured: ${configured("CLOUDFLARE_ACCESS_AUD")}`);
console.log(`Normalized administrator email count: ${config.adminEmails.size}`);
console.log(`Candidate administrator match: ${candidate ? (isConfiguredAdministrator(candidate, config) ? "yes" : "no") : "not checked"}`);
