import fs from "node:fs";
import path from "node:path";

process.env.NODE_ENV = "production";

const { env } = await import("../src/config/env.js");
const { cloudflareAccessConfig } = await import("../src/services/cloudflareAccess.js");
const { buildDeploymentConfigurationSummary } = await import("../src/services/deploymentConfiguration.js");
const { GOOGLE_SCOPES } = await import("../src/services/googleOAuth.js");

const cloudflare = cloudflareAccessConfig();
const outputPath = path.join(env.dataDir, "deployment-configuration.txt");
const summary = buildDeploymentConfigurationSummary({
  publicBaseUrl: env.PUBLIC_BASE_URL,
  port: env.PORT,
  cloudflareTeamDomain: cloudflare.teamDomain,
  cloudflareAudience: cloudflare.audience,
  allowedEmailDomain: cloudflare.allowedEmailDomain,
  cloudflareAccessEnabled: cloudflare.enabled,
  adminOverrideCount: cloudflare.adminEmails.size,
  googleProjectIdConfigured: Boolean(env.GOOGLE_PROJECT_ID),
  googleClientIdConfigured: Boolean(env.GOOGLE_CLIENT_ID),
  googleClientSecretConfigured: Boolean(env.GOOGLE_CLIENT_SECRET),
  googleRedirectUri: env.GOOGLE_REDIRECT_URI || null,
  googleScopes: GOOGLE_SCOPES,
  sessionSecretConfigured: Boolean(env.SESSION_SECRET)
});

fs.writeFileSync(outputPath, summary, { encoding: "utf8", mode: 0o600 });
console.log(summary);
console.log(`Non-secret configuration summary saved to: ${outputPath}`);
