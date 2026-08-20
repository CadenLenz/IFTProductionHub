process.env.NODE_ENV = "development";

if (process.env.MWI_MODE_PROBE === "1") {
  console.log(JSON.stringify({ nodeEnv: process.env.NODE_ENV }));
  process.exit(0);
}

await import("../src/server.js");
