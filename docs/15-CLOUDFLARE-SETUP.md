# Cloudflare setup

Production uses Cloudflare Tunnel for private origin connectivity and Cloudflare Access for identity verification. The Node application remains bound to `127.0.0.1` and is never exposed directly.

## Values to choose first

```text
Production hostname: <production-hostname>
Production port:     <production-port>
Team name:           <cloudflare-team-name>
Allowed email domain:<company.example>
Owner email:         <owner@company.example>
Additional admins:   <admin1@company.example>,<admin2@company.example>
```

Use the same production port in `.env` and the tunnel Service URL.

## Create the Access application

1. In the Cloudflare dashboard, open **Zero Trust > Access controls > Applications**.
2. Select **Create new application > Self-hosted and private > Add public hostname**.
3. Enter:
   - Application name: `IFT Production Hub`
   - Public hostname: `<production-hostname>`
   - Path: leave empty to protect the entire application
4. Add an **Allow** policy. Prefer exact company emails or the company email domain. Do not create a Bypass policy for the application or `/api`.
5. Select the intended identity provider. If only one provider is used, Instant Authentication may be enabled.
6. Save the application.
7. Open the application overview and copy its **Application Audience (AUD) Tag**.
8. Record the Zero Trust team domain shown by Cloudflare, for example `https://<cloudflare-team-name>.cloudflareaccess.com`.

Access applications deny by default; only identities matching an Allow policy reach the origin. The MWI Users list still controls the application role after Cloudflare verifies the email.

## Create the tunnel and route

1. Open **Networking > Tunnels**.
2. Select **Create a tunnel**, choose `cloudflared`, and name it `ift-production-hub`.
3. Choose the Mac's architecture and copy the dashboard's connector installation command.
4. Add a **Published application** route:
   - Hostname: `<production-hostname>`
   - Service URL:

     ```text
     http://127.0.0.1:<production-port>
     ```

5. Save the route. Do not use the public hostname as the Service URL and do not change the origin to HTTPS.
6. On the production Mac only, install `cloudflared` if needed and install the remotely managed connector as a boot service:

   ```bash
   brew install cloudflared
   sudo cloudflared service install <TUNNEL_TOKEN>
   ```

`<TUNNEL_TOKEN>` is a secret. Use the exact token from the dashboard command, do not save it in `.env`, and do not install the same connector on a development laptop.

## Copy into `.env`

Replace every angle-bracket placeholder before saving:

```dotenv
MWI_HOST=127.0.0.1
PORT=<production-port>
PUBLIC_BASE_URL=https://<production-hostname>

OWNER_EMAIL=<owner@company.example>
MWI_ADMIN_EMAILS=<admin1@company.example>,<admin2@company.example>

CLOUDFLARE_ACCESS_ENABLED=true
CLOUDFLARE_ACCESS_TEAM_DOMAIN=https://<cloudflare-team-name>.cloudflareaccess.com
CLOUDFLARE_ACCESS_AUD=<application-audience-tag>
CLOUDFLARE_ALLOWED_EMAIL_DOMAIN=<company.example>
```

If there are no additional administrators, leave `MWI_ADMIN_EMAILS=` blank. Every ordinary user still needs an active Users-list record whose email exactly matches the verified Cloudflare email.

## Verify

1. Check the local origin on the Mac:

   ```bash
   curl --fail --show-error http://127.0.0.1:<production-port>/api/health
   ```

2. Check both services:

   ```bash
   sudo launchctl print system/com.inspiredflight.mwi
   sudo launchctl print system/com.cloudflare.cloudflared
   ```

3. In **Networking > Tunnels**, confirm exactly the intended Mac connector is healthy.
4. Open `https://<production-hostname>` in a private browser window.
5. Confirm Cloudflare authentication appears and an allowed same-email MWI account opens.
6. Confirm an unlisted identity is denied.

For current dashboard terminology, see Cloudflare's guides for [self-hosted Access applications](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/), [tunnel routes](https://developers.cloudflare.com/tunnel/setup/), and [tunnel tokens](https://developers.cloudflare.com/tunnel/advanced/tunnel-tokens/).
