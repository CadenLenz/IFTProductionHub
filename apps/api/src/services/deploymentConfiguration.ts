export type DeploymentConfigurationInput = {
  publicBaseUrl: string;
  port: number;
  cloudflareTeamDomain: string | null;
  cloudflareAudience: string | null;
  allowedEmailDomain: string | null;
  cloudflareAccessEnabled: boolean;
  adminOverrideCount: number;
  googleProjectIdConfigured: boolean;
  googleClientIdConfigured: boolean;
  googleClientSecretConfigured: boolean;
  googleRedirectUri: string | null;
  googleScopes: readonly string[];
  sessionSecretConfigured: boolean;
};

function value(value: string | null | undefined) {
  return value?.trim() || "NOT CONFIGURED";
}

function configured(isConfigured: boolean) {
  return isConfigured ? "CONFIGURED" : "MISSING";
}

export function buildDeploymentConfigurationSummary(input: DeploymentConfigurationInput) {
  const publicUrl = input.publicBaseUrl.replace(/\/$/, "");
  const publicUrlObject = new URL(publicUrl);
  const localOrigin = `http://127.0.0.1:${input.port}`;
  const apiBaseUrl = `${publicUrl}/api`;
  const healthUrl = `${localOrigin}/api/health`;
  const adminOverrides = input.adminOverrideCount > 0
    ? `Configured: yes (${input.adminOverrideCount} ${input.adminOverrideCount === 1 ? "entry" : "entries"})`
    : "Configured: no";
  const scopes = input.googleScopes.length > 0
    ? input.googleScopes.map((scope) => `- ${scope}`).join("\n")
    : "- NOT CONFIGURED";

  return `========================================
MWI EXTERNAL CONFIGURATION
========================================

MWI PROJECT VALUES

Production URL:
${publicUrl}

Production hostname:
${publicUrlObject.host}

API base URL:
${apiBaseUrl}

Local health URL:
${healthUrl}

Application port:
${input.port}

Cloudflare team domain:
${value(input.cloudflareTeamDomain)}

Cloudflare Access AUD expected by backend:
${value(input.cloudflareAudience)}

Allowed email domain:
${value(input.allowedEmailDomain)}

Google OAuth callback:
${value(input.googleRedirectUri)}

Google OAuth origin:
${publicUrl}

Google OAuth scopes:
${scopes}

========================================
CLOUDFLARE CONFIGURATION
========================================

Application type:
Self-hosted Access application

Application hostname:
${publicUrlObject.host}

Protected URL:
${publicUrl}

Cloudflare Access team domain:
${value(input.cloudflareTeamDomain)}

Access Application Audience / AUD:
${value(input.cloudflareAudience)}

Identity:
Users must authenticate through Cloudflare Access.

MWI role source:
Verified Cloudflare email -> MWI database user record -> MWI role.

Expected email domain:
${value(input.allowedEmailDomain)}

Admin override emails:
${adminOverrides}

Important authentication note:
Do not configure Cloudflare role/group mapping for MWI roles. The application uses verified Cloudflare email -> MWI user record -> MWI role.

Cloudflare Access checklist:

[ ] Access application protects ${publicUrlObject.host}
[ ] Company identity provider is enabled
[ ] Authorized company identities can authenticate
[ ] Cf-Access-Jwt-Assertion reaches the origin
[ ] Application AUD matches: ${value(input.cloudflareAudience)}
[ ] Team domain matches: ${value(input.cloudflareTeamDomain)}
[ ] Break-glass administrator identity is permitted by Access policy if used

Cloudflare Tunnel / origin:

Public hostname:
${publicUrlObject.host}

Origin service:
${localOrigin}

Expected mapping:
${publicUrlObject.host} -> ${localOrigin}

Cloudflare Tunnel is external to the MWI setup script. Configure the existing tunnel to route the hostname above to the local origin shown above.

Origin connector rule:
Run this tunnel connector only on the macOS production server. Do not run the same tunnel token on another computer unless the application is also listening at ${localOrigin} on that computer. A healthy extra connector with no local MWI origin can receive traffic and return Cloudflare 502 errors.

========================================
GOOGLE CLOUD CONSOLE CONFIGURATION
========================================

OAuth client type:
Web application

Authorized JavaScript origin:
${publicUrl}

Authorized redirect URI:
${value(input.googleRedirectUri)}

Required Google APIs:
- Google Drive API

Google OAuth scopes:
${scopes}

Google OAuth is only used for Google Drive/Docs access. It does not determine the user's MWI role. Cloudflare Access authenticates MWI users.

ENV-TO-CONSOLE MAPPING

CLOUDFLARE_ACCESS_TEAM_DOMAIN
-> Cloudflare Zero Trust team domain

CLOUDFLARE_ACCESS_AUD
-> Access application Audience tag

CLOUDFLARE_ALLOWED_EMAIL_DOMAIN
-> Allowed verified email domain

PUBLIC_BASE_URL
-> Cloudflare protected URL and Google OAuth authorized JavaScript origin

GOOGLE_REDIRECT_URI
-> Google Cloud OAuth authorized redirect URI

GOOGLE_PROJECT_ID
-> Google Cloud project containing the OAuth client and enabled Drive API

GOOGLE_CLIENT_ID
-> Google Cloud OAuth web client ID

GOOGLE_CLIENT_SECRET
-> Google Cloud OAuth web client secret (value is never printed)

SESSION_SECRET
-> Application session signing secret (value is never printed)

CONFIGURATION STATUS

Cloudflare Access enabled: ${configured(input.cloudflareAccessEnabled)}
Cloudflare team domain: ${configured(Boolean(input.cloudflareTeamDomain))}
Cloudflare AUD: ${configured(Boolean(input.cloudflareAudience))}
Allowed email domain: ${input.allowedEmailDomain ? "CONFIGURED" : "NOT CONFIGURED (optional)"}
Google project ID: ${configured(input.googleProjectIdConfigured)}
Google client ID: ${configured(input.googleClientIdConfigured)}
Google client secret: ${configured(input.googleClientSecretConfigured)}
Google redirect URI: ${input.googleRedirectUri ? "CONFIGURED" : "MISSING"}
Session secret: ${configured(input.sessionSecretConfigured)}
Cloudflare Tunnel routing: VERIFY IN CONSOLE
Cloudflare Tunnel connector hosts: VERIFY ONLY THE INTENDED ORIGIN IS ACTIVE

========================================
NEXT
========================================

1. Verify the values above in Cloudflare.
2. Verify the values above in Google Cloud Console.
3. Open: ${publicUrl}
4. Test Cloudflare login.
5. Connect Google from an Engineering account if Drive/Docs access is needed.
`;
}
