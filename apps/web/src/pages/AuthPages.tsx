import { useState } from "react";
import { Alert, Box } from "@mui/material";
import { Button } from "@astryxdesign/core/Button";
import { VStack } from "@astryxdesign/core/Stack";
import { Heading } from "@astryxdesign/core/Text";
import type { UserAccount } from "../types/domain";
import { api } from "../services/api";
import { IftLogo } from "../components/IftLogo";

export type CloudflareAccessConfig = { teamDomain: string; audience: string };

export function cloudflareLoginUrl(returnTo: string, access: CloudflareAccessConfig) {
  const destination = new URL(returnTo);
  const login = new URL(`/cdn-cgi/access/login/${destination.hostname}`, access.teamDomain);
  login.searchParams.set("kid", access.audience);
  login.searchParams.set("redirect_url", `${destination.pathname}${destination.search}`);
  return login.toString();
}

export function AccountSelector({ accounts, verifiedEmail, onSelected }: { accounts: UserAccount[]; verifiedEmail?: string | null; onSelected: (user: UserAccount) => void }) {
  const [error, setError] = useState("");
  async function select(account: UserAccount) {
    setError("");
    try {
      const result = await api.selectAccount(account.id);
      onSelected(result.user);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to select that account.");
    }
  }
  return <Box className="loginPage"><Box className="loginPanel"><Box className="loginLogo"><IftLogo /></Box><VStack gap={4} className="loginForm">
    <Heading level={1}>Select Account</Heading>
    {verifiedEmail ? <div className="accountSelectorEmail">{verifiedEmail}</div> : null}
    {error ? <Alert severity="error" onClose={() => setError("")}>{error}</Alert> : null}
    <div className="accountSelectorList">{accounts.map((account) => <button type="button" className="accountSelectorButton" key={account.id} onClick={() => void select(account)}>
      <span>{account.displayName}</span><strong>{account.role === "administrator" ? "Engineer" : account.role.replaceAll("_", " ")}</strong>
    </button>)}</div>
  </VStack></Box></Box>;
}

export function CloudflareSignIn({ error, onContinue }: { error?: string | null; onContinue: () => void }) {
  return <Box className="loginPage"><Box className="loginPanel"><Box className="loginLogo"><IftLogo /></Box><VStack gap={4} className="loginForm">
    <Heading level={1}>Sign In</Heading>
    {error ? <Alert severity="error">{error}</Alert> : null}
    <Button label="Continue with Cloudflare" variant="primary" className="loginPrimaryButton" onClick={onContinue} />
  </VStack></Box></Box>;
}
