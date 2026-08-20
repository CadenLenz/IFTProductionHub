# Google Cloud setup

Google OAuth authorizes Engineering users to read/export Google Drive documents. It is not the IFT Production Hub sign-in method.

## Create the Google configuration

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create or select a project.
2. Record the **Project ID**. Do not use the project display name.
3. Open **APIs & Services > Library**, search for **Google Drive API**, and select **Enable**. The application exports Google Docs through Drive; Google Docs API is not required.
4. Open **Google Auth Platform** and complete **Branding**:
   - App name: `IFT Production Hub`
   - User support email: `<support-email@company.example>`
   - Authorized domain: `<company.example>`
   - Developer contact: `<support-email@company.example>`
5. Under **Audience**, select **Internal** for a Google Workspace-only deployment. If Internal is unavailable, select **External** and add the engineers who will connect Drive as test users until the app is published.
6. Under **Data Access**, add these scopes:

   ```text
   openid
   email
   profile
   https://www.googleapis.com/auth/drive.readonly
   ```

7. Open **Clients**, select **Create Client**, and choose **Web application**.
8. Enter:
   - Name: `IFT Production Hub Production`
   - Authorized JavaScript origins: leave empty
   - Authorized redirect URI:

     ```text
     https://<production-hostname>/api/auth/google/callback
     ```

9. Create the client and copy its Client ID and Client Secret. The redirect URI must match exactly, including `https`, hostname, path, case, and trailing-slash behavior.

## Copy into `.env`

Replace every angle-bracket placeholder before saving:

```dotenv
GOOGLE_PROJECT_ID=<google-cloud-project-id>
GOOGLE_CLIENT_ID=<numeric-id-and-suffix>.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=<google-oauth-client-secret>
GOOGLE_REDIRECT_URI=https://<production-hostname>/api/auth/google/callback

# Optional public client identifier used only by browser diagnostics.
VITE_GOOGLE_CLIENT_ID=<same-google-client-id>.apps.googleusercontent.com
```

Do not commit the completed values, upload the client-secret JSON to GitHub, or place the secret in any `VITE_*` variable.

## Verify

1. Run production preflight:

   ```bash
   NODE_ENV=production MWI_ENV_FILE="$HOME/Applications/Manufacturing Work Instructions/.env" "$HOME/.local/bin/npm" --prefix "$HOME/Applications/Manufacturing Work Instructions/current" run check:production
   ```

2. Sign in through Cloudflare as an engineer.
3. Use the Engineering Google connection action.
4. Select the expected Google account and approve Drive read access.
5. Confirm a Google Drive folder or Google Doc can be previewed.

If Google reports `redirect_uri_mismatch`, compare the registered URI and `GOOGLE_REDIRECT_URI` character-for-character. See Google's [web-server OAuth guide](https://developers.google.com/identity/protocols/oauth2/web-server).
