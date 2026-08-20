const confirm = process.argv.includes("--confirm-demo-reset");
const { resetDemo, demoCredentials } = await import("./demo-support.js");

await resetDemo(confirm);
console.log("Demo credentials:");
for (const credential of demoCredentials()) {
  console.log(`  ${credential.role}: ${credential.login}`);
}
