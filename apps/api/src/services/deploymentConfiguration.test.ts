import assert from "node:assert/strict";
import test from "node:test";
import { buildDeploymentConfigurationSummary } from "./deploymentConfiguration.js";

test("deployment configuration summary uses exact non-secret runtime values", () => {
  const summary = buildDeploymentConfigurationSummary({
    publicBaseUrl: "https://mwi.example.com/",
    port: 4000,
    cloudflareTeamDomain: "https://company.cloudflareaccess.com",
    cloudflareAudience: "expected-audience",
    allowedEmailDomain: "example.com",
    cloudflareAccessEnabled: true,
    adminOverrideCount: 2,
    googleProjectIdConfigured: true,
    googleClientIdConfigured: true,
    googleClientSecretConfigured: true,
    googleRedirectUri: "https://mwi.example.com/api/auth/google/callback",
    googleScopes: ["openid", "email", "profile", "https://www.googleapis.com/auth/drive.readonly"],
    sessionSecretConfigured: true
  });

  assert.match(summary, /Production hostname:\nmwi\.example\.com/);
  assert.match(summary, /Origin service:\nhttp:\/\/127\.0\.0\.1:4000/);
  assert.match(summary, /Authorized redirect URI:\nhttps:\/\/mwi\.example\.com\/api\/auth\/google\/callback/);
  assert.match(summary, /Required Google APIs:\n- Google Drive API/);
  assert.match(summary, /https:\/\/www\.googleapis\.com\/auth\/drive\.readonly/);
  assert.match(summary, /Admin override emails:\nConfigured: yes \(2 entries\)/);
  assert.match(summary, /Google client secret: CONFIGURED/);
  assert.doesNotMatch(summary, /Google Docs API/);
  assert.doesNotMatch(summary, /client-secret-value|session-secret-value/);
});

test("deployment configuration summary distinguishes missing values from measured values", () => {
  const summary = buildDeploymentConfigurationSummary({
    publicBaseUrl: "https://mwi.example.com",
    port: 3000,
    cloudflareTeamDomain: null,
    cloudflareAudience: null,
    allowedEmailDomain: null,
    cloudflareAccessEnabled: false,
    adminOverrideCount: 0,
    googleProjectIdConfigured: false,
    googleClientIdConfigured: false,
    googleClientSecretConfigured: false,
    googleRedirectUri: null,
    googleScopes: [],
    sessionSecretConfigured: false
  });

  assert.match(summary, /Cloudflare team domain:\nNOT CONFIGURED/);
  assert.match(summary, /Cloudflare Access enabled: MISSING/);
  assert.match(summary, /Allowed email domain: NOT CONFIGURED \(optional\)/);
  assert.match(summary, /Google client secret: MISSING/);
  assert.match(summary, /Google OAuth scopes:\n- NOT CONFIGURED/);
});

test("deployment configuration output reports only session-secret status", () => {
  const secret = "a".repeat(128);
  const summary = buildDeploymentConfigurationSummary({
    publicBaseUrl: "https://mwi.example.com",
    port: 3000,
    cloudflareTeamDomain: null,
    cloudflareAudience: null,
    allowedEmailDomain: null,
    cloudflareAccessEnabled: false,
    adminOverrideCount: 0,
    googleProjectIdConfigured: false,
    googleClientIdConfigured: false,
    googleClientSecretConfigured: false,
    googleRedirectUri: null,
    googleScopes: [],
    sessionSecretConfigured: secret.length > 0
  });

  assert.match(summary, /Session secret: CONFIGURED/);
  assert.doesNotMatch(summary, new RegExp(secret));
});
