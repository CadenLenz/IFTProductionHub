import crypto from "node:crypto";
import type { Request } from "express";

const GOOGLE_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export type GoogleOAuthStateCode =
  | "GOOGLE_OAUTH_STATE_MISSING"
  | "GOOGLE_OAUTH_STATE_MISMATCH"
  | "GOOGLE_OAUTH_STATE_EXPIRED"
  | "GOOGLE_OAUTH_STATE_REPLAYED";

export class GoogleOAuthStateError extends Error {
  status = 400;
  code: GoogleOAuthStateCode;

  constructor(code: GoogleOAuthStateCode) {
    super(messageForCode(code));
    this.code = code;
  }
}

function messageForCode(code: GoogleOAuthStateCode) {
  switch (code) {
    case "GOOGLE_OAUTH_STATE_MISSING":
      return "Google OAuth state is missing. Start Google sign-in again.";
    case "GOOGLE_OAUTH_STATE_MISMATCH":
      return "Google OAuth state did not match. Start Google sign-in again.";
    case "GOOGLE_OAUTH_STATE_EXPIRED":
      return "Google OAuth state expired. Start Google sign-in again.";
    case "GOOGLE_OAUTH_STATE_REPLAYED":
      return "Google OAuth state was already used. Start Google sign-in again.";
  }
}

export function generateGoogleOAuthState(req: Request, now = Date.now()) {
  const value = crypto.randomBytes(32).toString("base64url");
  req.session.googleOAuthState = {
    value,
    expiresAt: now + GOOGLE_OAUTH_STATE_TTL_MS
  };
  delete req.session.googleOAuthStateConsumedAt;
  return value;
}

export function consumeGoogleOAuthState(req: Request, suppliedState: unknown, now = Date.now()) {
  if (typeof suppliedState !== "string" || suppliedState.length === 0) {
    throw new GoogleOAuthStateError("GOOGLE_OAUTH_STATE_MISSING");
  }

  const expected = req.session.googleOAuthState;
  if (!expected) {
    if (req.session.googleOAuthStateConsumedAt) {
      throw new GoogleOAuthStateError("GOOGLE_OAUTH_STATE_REPLAYED");
    }
    throw new GoogleOAuthStateError("GOOGLE_OAUTH_STATE_MISSING");
  }

  delete req.session.googleOAuthState;
  req.session.googleOAuthStateConsumedAt = now;

  if (expected.expiresAt <= now) {
    throw new GoogleOAuthStateError("GOOGLE_OAUTH_STATE_EXPIRED");
  }
  if (suppliedState !== expected.value) {
    throw new GoogleOAuthStateError("GOOGLE_OAUTH_STATE_MISMATCH");
  }
}
