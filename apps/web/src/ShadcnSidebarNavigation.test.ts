import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const styles = readFileSync(resolve("src/styles.css"), "utf8");
const appSource = readFileSync(resolve("src/App.tsx"), "utf8");

test("authenticated navigation uses the official shadcn sidebar structure", () => {
  for (const name of [
    "SidebarProvider",
    "Sidebar",
    "SidebarHeader",
    "SidebarContent",
    "SidebarGroup",
    "SidebarGroupContent",
    "SidebarMenu",
    "SidebarMenuItem",
    "SidebarMenuButton",
    "SidebarFooter",
    "SidebarTrigger",
    "SidebarInset",
    "SidebarRail"
  ]) {
    assert.match(appSource, new RegExp(`\\b${name}\\b`));
  }
});

test("role dashboards are direct shadcn sidebar items", () => {
  assert.doesNotMatch(appSource, /CollapsibleTrigger/);
  assert.doesNotMatch(appSource, /CollapsibleContent/);
  assert.match(appSource, /item\.label === "Dashboard" \? `\$\{navSection\.title\} Dashboard`/);
});

test("navigation exposes one dashboard per role area and keeps administration separate", () => {
  assert.doesNotMatch(appSource, /label:\s*"Overview"/);
  assert.equal(appSource.match(/label:\s*"Dashboard"/g)?.length, 4);
  assert.doesNotMatch(appSource, /label:\s*"QC Documents"/);
  assert.match(appSource, /title:\s*"Administration"/);
  assert.match(appSource, /label:\s*"Users"/);
  assert.match(appSource, /selectEngineerView\("instructions"\)/);
  assert.match(appSource, /input\.canManageUsers/);
});

test("custom side-navigation handle and drawer code is removed", () => {
  assert.doesNotMatch(appSource, /SideNavigationHandle/);
  assert.doesNotMatch(appSource, /navigationHandle/);
  assert.doesNotMatch(appSource, /MobileNav/);
  assert.doesNotMatch(appSource, /SideNav/);
  assert.doesNotMatch(styles, /navigationHandle/);
  assert.doesNotMatch(styles, /navigationDrawer/);
  assert.doesNotMatch(styles, /appSideNav/);
  assert.doesNotMatch(styles, /clip-path/);
});

test("shadcn sidebar theme maps active and focus states to IFT orange", () => {
  assert.match(styles, /--sidebar-primary:\s*#D96A22;/);
  assert.match(styles, /--sidebar-accent:\s*#FFF0E6;/);
  assert.match(styles, /--sidebar-accent-foreground:\s*#A94E18;/);
  assert.match(styles, /--sidebar-ring:\s*rgba\(217, 106, 34, 0\.42\);/);
});
