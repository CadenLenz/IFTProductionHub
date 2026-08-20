import test from "node:test";
import assert from "node:assert/strict";
import type { Request } from "express";
import { consumeGoogleOAuthState, generateGoogleOAuthState, GoogleOAuthStateError } from "./googleOAuthState.js";

function requestWithSession(session: Record<string, unknown> = {}) {
  return { session } as unknown as Request;
}

function assertStateError(error: unknown, code: string) {
  assert.ok(error instanceof GoogleOAuthStateError);
  assert.equal(error.code, code);
  assert.equal(error.status, 400);
}

test("generates a cryptographically strong state and stores only expected state metadata in session", () => {
  const req = requestWithSession();
  const state = generateGoogleOAuthState(req, 1_000);
  assert.match(state, /^[A-Za-z0-9_-]+$/);
  assert.equal(state.length > 32, true);
  assert.deepEqual(req.session.googleOAuthState, {
    value: state,
    expiresAt: 601_000
  });
});

test("consumes matching OAuth state exactly once", () => {
  const req = requestWithSession();
  const state = generateGoogleOAuthState(req, 2_000);
  consumeGoogleOAuthState(req, state, 3_000);
  assert.equal(req.session.googleOAuthState, undefined);
  assert.equal(req.session.googleOAuthStateConsumedAt, 3_000);

  assert.throws(() => consumeGoogleOAuthState(req, state, 4_000), (error) => {
    assertStateError(error, "GOOGLE_OAUTH_STATE_REPLAYED");
    return true;
  });
});

test("rejects missing, mismatched, and expired OAuth state", () => {
  assert.throws(() => consumeGoogleOAuthState(requestWithSession(), undefined), (error) => {
    assertStateError(error, "GOOGLE_OAUTH_STATE_MISSING");
    return true;
  });

  const mismatchReq = requestWithSession();
  const state = generateGoogleOAuthState(mismatchReq, 1_000);
  assert.throws(() => consumeGoogleOAuthState(mismatchReq, `${state}-bad`, 2_000), (error) => {
    assertStateError(error, "GOOGLE_OAUTH_STATE_MISMATCH");
    return true;
  });

  const expiredReq = requestWithSession();
  const expiredState = generateGoogleOAuthState(expiredReq, 1_000);
  assert.throws(() => consumeGoogleOAuthState(expiredReq, expiredState, 601_001), (error) => {
    assertStateError(error, "GOOGLE_OAUTH_STATE_EXPIRED");
    return true;
  });
});
