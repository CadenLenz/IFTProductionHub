const { seedDemo, demoCredentials } = await import("./demo-support.js");

await seedDemo();
console.log("Demo credentials:");
for (const credential of demoCredentials()) {
  console.log(`  ${credential.role}: ${credential.login}`);
}
