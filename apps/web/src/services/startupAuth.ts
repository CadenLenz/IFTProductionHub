import type { AuthMeResponse, AuthSession, UserAccount } from "../types/domain";
import type { GoogleAuthStatus, HealthResponse } from "./api";

export const API_UNREACHABLE_MESSAGE = "Unable to reach the work-instructions API.";

export const emptySession: AuthSession = { authenticated: false, locked: false, mustChangePin: false, user: null };

export interface StartupApi {
  health(): Promise<HealthResponse>;
  googleAuthStatus(): Promise<GoogleAuthStatus>;
  session(): Promise<AuthSession>;
  me(): Promise<AuthMeResponse | null>;
}

export interface AccountSwitchApi {
  logout(): Promise<{ accountSelectionRequired: boolean } | undefined>;
  session(): Promise<AuthSession>;
}

export interface StartupAuthState {
  health: HealthResponse;
  googleStatus: GoogleAuthStatus;
  session: AuthSession;
  configurationError: string | null;
  googleConnected: boolean;
  connectedEmail: string | null;
  currentUser: UserAccount | null;
}

function authenticatedUser(me: AuthMeResponse | null): UserAccount | null {
  return me && me.authenticated ? me : null;
}

export async function loadStartupAuth(api: StartupApi): Promise<StartupAuthState> {
  const health = await api.health();
  let currentSession: AuthSession;
  try {
    currentSession = await api.session();
  } catch (error) {
    if (!health.cloudflareAccessEnabled) throw error;
    return {
      health,
      googleStatus: { configured: false, connected: false, connectedEmail: null, connectedAt: null, configurationError: null },
      session: emptySession,
      configurationError: error instanceof Error ? error.message : "Cloudflare Access authentication failed.",
      googleConnected: false,
      connectedEmail: null,
      currentUser: null
    };
  }
  const [googleStatus, me] = await Promise.all([api.googleAuthStatus(), api.me()]);
  const user = authenticatedUser(me);
  const refreshedSession = user
    ? { ...currentSession, authenticated: true, user, mustChangePin: user.mustChangePin }
    : currentSession.accountSelectionRequired ? { ...currentSession, authenticated: false, user: null, mustChangePin: false } : emptySession;

  return {
    health,
    googleStatus,
    session: refreshedSession.authenticated || refreshedSession.accountSelectionRequired ? refreshedSession : emptySession,
    configurationError: googleStatus.configurationError ?? health.configurationError ?? null,
    googleConnected: Boolean(googleStatus.connected),
    connectedEmail: googleStatus.connectedEmail ?? null,
    currentUser: user
  };
}

export async function switchApplicationAccount(api: AccountSwitchApi) {
  const logoutState = await api.logout();
  if (!logoutState?.accountSelectionRequired) return emptySession;
  const selectionSession = await api.session();
  if (!selectionSession.accountSelectionRequired || selectionSession.authenticated || selectionSession.user) {
    throw new Error("MWI could not enter account-selection mode. Refresh the page and try again.");
  }
  return { ...selectionSession, authenticated: false, user: null, mustChangePin: false };
}
