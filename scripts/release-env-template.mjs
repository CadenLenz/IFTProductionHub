export function assertPlaceholderEnvironment(content) {
  const values = new Map();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const separator = line.indexOf("=");
    values.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim().replace(/^(["'])(.*)\1$/, "$2"));
  }
  const blank = ["MWI_DATA_DIR", "MWI_LOG_DIR", "SESSION_SECRET", "MWI_ADMIN_EMAILS"];
  const placeholder = ["PUBLIC_BASE_URL", "OWNER_EMAIL", "GOOGLE_PROJECT_ID", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI"];
  if (blank.some((name) => values.get(name) !== "")) throw new Error("Release .env must keep secret and operator-specific values blank.");
  if (placeholder.some((name) => !values.get(name)?.includes("<"))) throw new Error("Release .env must contain placeholders only.");
  if (values.get("CLOUDFLARE_ACCESS_ENABLED") !== "false") throw new Error("Release .env must not enable an unconfigured Cloudflare Access boundary.");
}
