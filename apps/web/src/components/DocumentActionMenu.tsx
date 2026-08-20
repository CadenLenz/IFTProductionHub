import { DropdownMenu, type DropdownMenuItemData, type DropdownMenuOption } from "@astryxdesign/core/DropdownMenu";
import { MoreHorizontal } from "lucide-react";

export interface DocumentActionGroups {
  document?: DropdownMenuItemData[];
  publishing?: DropdownMenuItemData[];
  manage?: DropdownMenuItemData[];
}

export function buildDocumentActionSections(groups: DocumentActionGroups): DropdownMenuOption[] {
  return [
    groups.document?.length ? { type: "section" as const, title: "Document", items: groups.document } : null,
    groups.publishing?.length ? { type: "section" as const, title: "Publishing", items: groups.publishing } : null,
    groups.manage?.length ? { type: "section" as const, title: "Manage", items: groups.manage } : null
  ].filter((section): section is Exclude<typeof section, null> => section !== null);
}

export function DocumentActionMenu({ label, groups }: { label: string; groups: DocumentActionGroups }) {
  return (
    <DropdownMenu
      button={{ label, icon: <MoreHorizontal aria-hidden="true" />, isIconOnly: true, variant: "ghost", size: "sm" }}
      items={buildDocumentActionSections(groups)}
      placement="below"
    />
  );
}
