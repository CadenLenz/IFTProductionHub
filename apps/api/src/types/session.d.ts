import "express-session";
import type { Role } from "./domain.js";

declare module "express-session" {
  interface SessionData {
    userId?: string;
    role?: Role;
    authMethod?: "technician_pin" | "google_oauth" | "cloudflare_access";
    roleResolutionSource?: "database" | "admin_override";
    verifiedIdentityEmail?: string;
    accountSelectionRequired?: boolean;
    selectedIdentityAccountId?: string;
    locked?: boolean;
    mustChangePin?: boolean;
    returnTo?: string;
    csrfToken?: string;
    createdAt?: number;
    googleOAuthState?: {
      value: string;
      expiresAt: number;
    };
    googleOAuthStateConsumedAt?: number;
  }
}
