export function displayNameInitials(displayName: string | null | undefined, fallbackEmail?: string | null) {
  const source = displayName?.trim() || fallbackEmail?.trim().split("@")[0] || "";
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length === 1) return parts[0][0]?.toUpperCase() ?? "";
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}
