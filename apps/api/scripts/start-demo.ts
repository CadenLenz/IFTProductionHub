process.env.NODE_ENV = "development";
process.env.APP_ENV = "demo";
process.env.ALLOW_DEMO_SEED = "true";

if (process.env.MWI_MODE_PROBE === "1") {
  console.log(JSON.stringify({ nodeEnv: process.env.NODE_ENV, appEnv: process.env.APP_ENV }));
  process.exit(0);
}

await import("../src/server.js");
