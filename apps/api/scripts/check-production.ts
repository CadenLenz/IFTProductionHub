process.env.NODE_ENV = "production";

const { env } = await import("../src/config/env.js");
const { productionConfigChecks } = await import("../src/services/productionConfig.js");

if (process.env.MWI_MODE_PROBE === "1") {
  console.log(JSON.stringify({ nodeEnv: env.NODE_ENV }));
  process.exit(0);
}

console.log("Manufacturing Work Instructions production configuration check");
console.log(`Data directory: ${env.dataDir}`);
for (const check of productionConfigChecks()) {
  console.log(`${check.ok ? "OK" : "MISSING"} ${check.name}: ${check.detail}`);
}
const failed = productionConfigChecks().filter((check) => !check.ok);
if (failed.length > 0) process.exit(1);
