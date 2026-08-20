import test from "node:test";
import assert from "node:assert/strict";
import { API_UNREACHABLE_MESSAGE, emptySession, loadStartupAuth, switchApplicationAccount, type StartupApi } from "./startupAuth";
import type { AuthMeResponse, AuthSession, Role, UserAccount } from "../types/domain";

const minimalHealth = {
  status: "ok" as const,
  googleConfigured: true,
  timeDataRetentionDays: 90,
  timestamp: "2026-07-22T00:00:00.000Z"
};

const unauthenticatedSession: AuthSession = { authenticated: false, locked: false, mustChangePin: false, user: null };
const unauthenticatedMe: AuthMeResponse = { authenticated: false };

function apiStub(overrides: Partial<StartupApi> = {}): StartupApi {
  return {
    health: async () => minimalHealth,
    googleAuthStatus: async () => ({
      configured: true,
      connected: false,
      connectedEmail: null,
      connectedAt: null,
      configurationError: null
    }),
    session: async () => unauthenticatedSession,
    me: async () => unauthenticatedMe,
    ...overrides
  };
}

function cloudflareUser(role: Role): UserAccount {
  return {
    id: `${role}-id`,
    displayName: `${role} user`,
    disambiguationLabel: null,
    email: `${role}@example.com`,
    role,
    accountType: "google_oauth",
    owner: false,
    active: true,
    mustChangePin: false,
    lastLoginAt: null,
    createdAt: "2026-08-11T00:00:00.000Z",
    teams: []
  };
}

test("frontend startup accepts minimal production health response", async () => {
  const result = await loadStartupAuth(apiStub());
  assert.deepEqual(result.health, minimalHealth);
  assert.equal(result.googleConnected, false);
  assert.equal(result.connectedEmail, null);
  assert.deepEqual(result.session, emptySession);
  assert.equal(result.configurationError, null);
});

test("frontend startup reads Google connection details from auth status", async () => {
  const result = await loadStartupAuth(apiStub({
    googleAuthStatus: async () => ({
      configured: true,
      connected: true,
      connectedEmail: "engineer@example.com",
      connectedAt: "2026-07-22T00:00:00.000Z",
      configurationError: null
    })
  }));
  assert.equal(result.googleConnected, true);
  assert.equal(result.connectedEmail, "engineer@example.com");
});

test("network failure still uses the API unreachable startup message", async () => {
  await assert.rejects(
    () => loadStartupAuth(apiStub({ health: async () => { throw new Error("network down"); } })),
    /network down/
  );
  assert.equal(API_UNREACHABLE_MESSAGE, "Unable to reach the work-instructions API.");
});

test("Cloudflare bootstrap failure returns a resolved unauthorized state without loading local login data", async () => {
  let meCalled = false;
  const result = await loadStartupAuth(apiStub({
    health: async () => ({ ...minimalHealth, cloudflareAccessEnabled: true }),
    session: async () => { throw new Error("Your company identity was verified, but you do not have an MWI account. Contact an administrator."); },
    me: async () => { meCalled = true; return unauthenticatedMe; }
  }));
  assert.equal(result.session.authenticated, false);
  assert.match(result.configurationError ?? "", /do not have an MWI account/i);
  assert.equal(meCalled, false);
});

test("Cloudflare session bootstrap completes before user detail requests", async () => {
  const calls: string[] = [];
  await loadStartupAuth(apiStub({
    health: async () => { calls.push("health"); return { ...minimalHealth, cloudflareAccessEnabled: true }; },
    session: async () => { calls.push("session"); return unauthenticatedSession; },
    me: async () => { calls.push("me"); return unauthenticatedMe; },
    googleAuthStatus: async () => { calls.push("google"); return { configured: false, connected: false, connectedEmail: null, connectedAt: null, configurationError: null }; }
  }));
  assert.deepEqual(calls.slice(0, 2), ["health", "session"]);
});

for (const role of ["administrator", "engineer", "technician"] as const) {
  test(`Cloudflare-valid ${role} becomes an automatic authenticated MWI session`, async () => {
    const user = cloudflareUser(role);
    const result = await loadStartupAuth(apiStub({
      health: async () => ({ ...minimalHealth, cloudflareAccessEnabled: true }),
      session: async () => ({ authenticated: true, locked: false, mustChangePin: false, authMethod: "cloudflare_access", user }),
      me: async () => ({ authenticated: true, ...user }),
      googleAuthStatus: async () => ({ configured: true, connected: false, connectedEmail: null, connectedAt: null, configurationError: null })
    }));
    assert.equal(result.session.authenticated, true);
    assert.equal(result.session.user?.role, role);
    assert.equal(result.session.mustChangePin, false);
  });
}

test("disconnected Google OAuth does not block basic Cloudflare Engineering authentication", async () => {
  const user = cloudflareUser("engineer");
  const result = await loadStartupAuth(apiStub({
    health: async () => ({ ...minimalHealth, cloudflareAccessEnabled: true }),
    session: async () => ({ authenticated: true, locked: false, mustChangePin: false, authMethod: "cloudflare_access", user }),
    me: async () => ({ authenticated: true, ...user }),
    googleAuthStatus: async () => ({ configured: true, connected: false, connectedEmail: null, connectedAt: null, configurationError: null })
  }));
  assert.equal(result.session.user?.role, "engineer");
  assert.equal(result.googleConnected, false);
  assert.equal(result.configurationError, null);
});

test("signed-out verified identity retains account selection state", async () => {
  const accounts = [cloudflareUser("engineer"), cloudflareUser("qc")];
  const result = await loadStartupAuth(apiStub({
    health: async () => ({ ...minimalHealth, cloudflareAccessEnabled: true }),
    session: async () => ({ authenticated: false, locked: false, mustChangePin: false, authMethod: "cloudflare_access", user: null, verifiedIdentityEmail: "person@example.com", accountSelectionRequired: true, availableAccounts: accounts }),
    me: async () => unauthenticatedMe
  }));
  assert.equal(result.session.authenticated, false);
  assert.equal(result.session.accountSelectionRequired, true);
  assert.equal(result.session.verifiedIdentityEmail, "person@example.com");
  assert.deepEqual(result.session.availableAccounts?.map((account) => account.role), ["engineer", "qc"]);
});

test("frontend Sign Out consumes persistent account-selection state and exposes alternate roles", async () => {
  const accounts = [cloudflareUser("technician"), cloudflareUser("qc")];
  const calls: string[] = [];
  const result = await switchApplicationAccount({
    logout: async () => {
      calls.push("logout");
      return { accountSelectionRequired: true };
    },
    session: async () => {
      calls.push("session");
      return {
        authenticated: false,
        locked: false,
        mustChangePin: false,
        authMethod: "cloudflare_access",
        user: null,
        verifiedIdentityEmail: "employee@example.com",
        accountSelectionRequired: true,
        availableAccounts: accounts
      };
    }
  });
  assert.deepEqual(calls, ["logout", "session"]);
  assert.equal(result.authenticated, false);
  assert.equal(result.accountSelectionRequired, true);
  assert.equal(result.verifiedIdentityEmail, "employee@example.com");
  assert.deepEqual(result.availableAccounts?.map((account) => account.role), ["technician", "qc"]);
});

test("frontend account-selection state survives a session API refresh without Cloudflare or Google login", async () => {
  const accounts = [cloudflareUser("engineer"), cloudflareUser("qc")];
  const selectionSession: AuthSession = {
    authenticated: false,
    locked: false,
    mustChangePin: false,
    authMethod: "cloudflare_access",
    user: null,
    verifiedIdentityEmail: "refresh@example.com",
    accountSelectionRequired: true,
    availableAccounts: accounts
  };
  const first = await loadStartupAuth(apiStub({
    health: async () => ({ ...minimalHealth, cloudflareAccessEnabled: true }),
    session: async () => selectionSession,
    me: async () => unauthenticatedMe
  }));
  const second = await loadStartupAuth(apiStub({
    health: async () => ({ ...minimalHealth, cloudflareAccessEnabled: true }),
    session: async () => selectionSession,
    me: async () => unauthenticatedMe
  }));
  assert.equal(first.session.accountSelectionRequired, true);
  assert.equal(second.session.accountSelectionRequired, true);
  assert.deepEqual(second.session.availableAccounts?.map((account) => account.id), accounts.map((account) => account.id));
});
