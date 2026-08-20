import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { cloudflareLoginUrl } from "./AuthPages";

test("Cloudflare login URL preserves the requested application destination", () => {
  const target = "https://mwi.example.com/production?view=jobs";
  const result = new URL(cloudflareLoginUrl(target, { teamDomain: "https://ift.cloudflareaccess.com", audience: "application-audience" }));
  assert.equal(result.origin, "https://ift.cloudflareaccess.com");
  assert.equal(result.pathname, "/cdn-cgi/access/login/mwi.example.com");
  assert.equal(result.searchParams.get("kid"), "application-audience");
  assert.equal(result.searchParams.get("redirect_url"), "/production?view=jobs");
});

test("Cloudflare account selection uses the verified server account list without PIN or Google login", () => {
  const source = fs.readFileSync(new URL("./AuthPages.tsx", import.meta.url), "utf8");
  assert.match(source, /function AccountSelector/);
  assert.match(source, /api\.selectAccount\(account\.id\)/);
  assert.match(source, /Select Account/);
  assert.doesNotMatch(source, /PIN|googleAuth|Google OAuth/);
});
