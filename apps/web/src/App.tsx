import { Suspense, useEffect, useState, type ReactNode } from "react";
import {
  Factory,
  FileText,
  Home,
  LogOut,
  ShieldCheck,
  Timer,
  Users,
} from "lucide-react";
import { AppShell } from "@astryxdesign/core/AppShell";
import { Banner } from "@astryxdesign/core/Banner";
import { Button as AstryxButton } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TopNav } from "@astryxdesign/core/TopNav";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AuthSession } from "./types/domain";
import { AccountSelector, CloudflareSignIn, cloudflareLoginUrl, type CloudflareAccessConfig } from "./pages/AuthPages";
import { api } from "./services/api";
import { API_UNREACHABLE_MESSAGE, emptySession, loadStartupAuth, switchApplicationAccount } from "./services/startupAuth";
import { defaultLandingPath, effectiveRoleAccess } from "./services/roleAccess";
import { technicianJobIdFromPath } from "./pages/technicianJobExecution";
import { timeAssemblyIdFromPath } from "./pages/timeDashboardRoute";
import { PageErrorBoundary } from "./components/PageErrorBoundary";
import { lazyRoute } from "./components/lazyRoute";

const TechnicianStation = lazyRoute(() => import("./pages/TechnicianStation").then((module) => ({ default: module.TechnicianStation })));
const EngineerDashboard = lazyRoute(() => import("./pages/EngineerDashboard").then((module) => ({ default: module.EngineerDashboard })));
const ProductionWorkflow = lazyRoute(() => import("./pages/ProductionWorkflow").then((module) => ({ default: module.ProductionWorkflow })));
const ManageUsers = lazyRoute(() => import("./pages/ManageUsers").then((module) => ({ default: module.ManageUsers })));
const QCDashboard = lazyRoute(() => import("./pages/QCDashboard").then((module) => ({ default: module.QCDashboard })));

export default function App() {
  const [path, setPath] = useState(window.location.pathname);
  const [section, setSection] = useState<"technician" | "engineer" | "admin" | "production" | "qc">("technician");
  const [technicianView, setTechnicianView] = useState<"home" | "instructions" | "jobs" | "acknowledgements">(() => technicianViewFromUrl());
  const [engineerView, setEngineerView] = useState<EngineerView>("instructions");
  const [productionView, setProductionView] = useState<ProductionView>("dashboard");
  const [qcView, setQcView] = useState<QcView>("dashboard");
  const [configurationError, setConfigurationError] = useState<string | null>(null);
  const [googleConnected, setGoogleConnected] = useState(false);
  const [connectedEmail, setConnectedEmail] = useState<string | null>(null);
  const [session, setSession] = useState<AuthSession>(emptySession);
  const [authLoading, setAuthLoading] = useState(true);
  const [cloudflareAccess, setCloudflareAccess] = useState<CloudflareAccessConfig | null>(null);
  const protectedAssemblyPath = path.startsWith("/instructions/");
  const protectedJobPath = Boolean(technicianJobIdFromPath(path));
  const timeAssemblyId = timeAssemblyIdFromPath(path);
  const roleAccess = effectiveRoleAccess(session.user);
  const canEngineer = roleAccess.engineeringPages;
  const canManageUsers = roleAccess.administration;
  const canProduction = roleAccess.productionDashboard;
  const canProductionManage = roleAccess.productionManagement;
  const canQc = roleAccess.qcExecution;
  const canQcAccess = roleAccess.qcPages;

  async function refreshAuth() {
    const startup = await loadStartupAuth(api);
    const startupRoleAccess = effectiveRoleAccess(startup.session.user);
    canonicalizeDashboardQuery(window.location.pathname);
    let requestedPath = window.location.pathname;
    setConfigurationError(startup.configurationError);
    setCloudflareAccess(startup.health.cloudflareAccess ?? null);
    setGoogleConnected(startup.googleConnected);
    setConnectedEmail(startup.connectedEmail);
    setSession(startup.session);
    if (startup.session.authenticated && startup.health.cloudflareAccessEnabled && isLegacyAuthenticationPath(requestedPath)) {
      requestedPath = defaultLandingPath(startup.session.user?.role, Boolean(startup.session.user?.owner));
      window.history.replaceState(null, "", requestedPath);
      setPath(requestedPath);
    }
    if (startup.session.authenticated && (window.location.pathname.startsWith("/instructions/") || technicianJobIdFromPath(window.location.pathname))) {
      setSection("technician");
      setTechnicianView("instructions");
      return;
    }
    if (startup.session.authenticated && requestedPath === "/technician" && startupRoleAccess.technicianPages) {
      setSection("technician");
      setTechnicianView(technicianViewFromUrl());
      return;
    }
    if (startup.session.authenticated && requestedPath === "/production" && startupRoleAccess.productionDashboard) {
      setSection("production");
      setProductionView(productionViewFromUrl());
      return;
    }
    if (startup.session.authenticated && (requestedPath === "/qc" || requestedPath === "/qc/documents") && startupRoleAccess.qcPages) {
      setSection("qc");
      setQcView("dashboard");
      if (requestedPath === "/qc/documents") {
        const params = new URLSearchParams(window.location.search);
        params.set("tab", "documents");
        window.history.replaceState(null, "", `/qc?${params}`);
        setPath("/qc");
      }
      return;
    }
    if (startup.session.authenticated && (requestedPath === "/engineering" || timeAssemblyIdFromPath(requestedPath)) && startupRoleAccess.engineeringPages) {
      setSection("engineer");
      setEngineerView(timeAssemblyIdFromPath(requestedPath) ? "time" : engineerViewFromUrl());
      return;
    }
    if (startup.session.authenticated && requestedPath === "/admin" && startupRoleAccess.administration) {
      setSection("admin");
      return;
    }
    if (startup.session.user?.owner || startup.session.user?.role === "administrator") {
      if (window.location.pathname === "/admin") {
        setSection("admin");
      } else {
        setSection("engineer");
        setEngineerView("instructions");
      }
      if (window.location.pathname === "/technician-login") {
        window.history.replaceState(null, "", "/admin");
        setPath("/admin");
      }
    } else if (startup.session.user?.role === "engineer") {
      setSection("engineer");
      setEngineerView("instructions");
      if (window.location.pathname === "/technician-login") {
        window.history.replaceState(null, "", "/engineering");
        setPath("/engineering");
      }
    } else if (startup.session.user?.role === "production_manager") {
      setSection("production");
      setProductionView("dashboard");
    } else if (startup.session.user?.role === "qc") {
      setSection("qc");
      setQcView("dashboard");
      if (!window.location.pathname.startsWith("/instructions/") && !technicianJobIdFromPath(window.location.pathname) && window.location.pathname !== "/qc" && window.location.pathname !== "/qc/documents") {
        window.history.replaceState(null, "", "/qc");
        setPath("/qc");
      }
    }
  }

  useEffect(() => {
    void refreshAuth().catch((error) => setConfigurationError(error instanceof Error ? error.message : API_UNREACHABLE_MESSAGE)).finally(() => setAuthLoading(false));
    const listener = (event: MessageEvent) => {
      if (event.data?.type === "google-oauth-connected") void refreshAuth();
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  useEffect(() => {
    const updatePath = () => {
      setPath(window.location.pathname);
      if (window.location.pathname === "/" || window.location.pathname === "/technician") setTechnicianView(technicianViewFromUrl());
      if (window.location.pathname === "/engineering" || timeAssemblyIdFromPath(window.location.pathname)) {
        setEngineerView(timeAssemblyIdFromPath(window.location.pathname) ? "time" : engineerViewFromUrl());
      }
    };
    window.addEventListener("popstate", updatePath);
    return () => window.removeEventListener("popstate", updatePath);
  }, []);

  useEffect(() => {
    if (path === "/technician" && roleAccess.technicianPages) {
      setSection("technician");
      setTechnicianView(technicianViewFromUrl());
      return;
    }
    if ((protectedAssemblyPath || protectedJobPath) && session.authenticated) {
      setSection("technician");
      setTechnicianView("instructions");
      return;
    }
    if (path === "/admin" && canManageUsers) {
      setSection("admin");
      return;
    }
    if ((path === "/engineering/overview" || path === "/engineering-overview") && canEngineer) {
      window.history.replaceState(null, "", "/engineering");
      setPath("/engineering");
      setSection("engineer");
      setEngineerView("instructions");
      return;
    }
    if ((path !== "/engineering" && !timeAssemblyId) || !canEngineer) return;
    setSection("engineer");
    setEngineerView(timeAssemblyId ? "time" : engineerViewFromUrl());
  }, [path, canEngineer, protectedAssemblyPath, protectedJobPath, timeAssemblyId, session.authenticated, roleAccess.technicianPages]);

  useEffect(() => {
    if (path === "/production" && productionViewFromUrl() === "qc" && canQcAccess) {
      window.history.replaceState(null, "", "/qc");
      setPath("/qc");
      setSection("qc");
      setQcView("dashboard");
      return;
    }
    if (path !== "/production" || !canProduction) return;
    setSection("production");
    setProductionView(productionViewFromUrl());
  }, [path, canProduction, canQcAccess]);

  useEffect(() => {
    if (!canQcAccess) return;
    if (path === "/qc") {
      setSection("qc");
      setQcView("dashboard");
    } else if (path === "/qc/documents") {
      const params = new URLSearchParams(window.location.search);
      params.set("tab", "documents");
      window.history.replaceState(null, "", `/qc?${params}`);
      setPath("/qc");
      setSection("qc");
      setQcView("dashboard");
    }
  }, [path, canQcAccess]);

  async function connectGoogle() {
    try {
      const { url } = await api.googleAuthUrl();
      window.location.assign(url);
    } catch (error) {
      setConfigurationError(error instanceof Error ? error.message : "Google OAuth is not configured. Check the server environment variables.");
    }
  }

  async function disconnectGoogle() {
    try {
      const status = await api.disconnectGoogle();
      setGoogleConnected(status.connected);
      setConnectedEmail(status.connectedEmail);
    } catch (error) {
      setConfigurationError(error instanceof Error ? error.message : "Unable to disconnect Google.");
    }
  }

  async function logout() {
    const nextSession = await switchApplicationAccount(api);
    setSession(nextSession);
    setSection("technician");
    setTechnicianView("home");
    window.history.replaceState(null, "", "/");
    setPath("/");
  }

  function continueWithCloudflare() {
    if (!cloudflareAccess) {
      setConfigurationError("Cloudflare Access is not configured for this application.");
      return;
    }
    const returnTo = `${window.location.origin}${path}${window.location.search}`;
    window.location.assign(cloudflareLoginUrl(returnTo, cloudflareAccess));
  }

  function selectTechnicianView(view: typeof technicianView) {
    setSection("technician");
    setTechnicianView(view);
    const nextUrl = technicianViewHref(view);
    window.history.pushState(null, "", nextUrl);
    setPath("/technician");
  }

  function selectEngineerView(view: EngineerView) {
    if (!canEngineer) {
      void connectGoogle();
      return;
    }
    setSection("engineer");
    setEngineerView(view);
    const nextUrl = view === "instructions" ? "/engineering" : `/engineering?tab=${view}`;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.pushState(null, "", nextUrl);
      setPath("/engineering");
    }
  }

  function selectAdminView() {
    if (!canManageUsers) return;
    setSection("admin");
    if (window.location.pathname !== "/admin") {
      window.history.pushState(null, "", "/admin");
      setPath("/admin");
    }
  }

  function selectProductionView(view: ProductionView) {
    setSection("production");
    setProductionView(view);
    const nextUrl = view === "dashboard" ? "/production" : `/production?view=${view}`;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.pushState(null, "", nextUrl);
      setPath("/production");
    }
  }

  function selectQcView(view: QcView) {
    if (!canQcAccess) return;
    setSection("qc");
    setQcView(view);
    const nextUrl = view === "dashboard" ? "/qc" : "/qc/documents";
    if (window.location.pathname !== nextUrl) {
      window.history.pushState(null, "", nextUrl);
      setPath(nextUrl);
    }
  }

  if (authLoading) return <AppShell contentPadding={6} height="auto"><Text>Loading...</Text></AppShell>;
  if (!session.authenticated) {
    if (session.accountSelectionRequired) {
      return <AccountSelector accounts={session.availableAccounts ?? []} verifiedEmail={session.verifiedIdentityEmail} onSelected={(user) => {
        const destination = defaultLandingPath(user.role, user.owner);
        window.history.replaceState(null, "", destination);
        setPath(destination);
        void refreshAuth();
      }} />;
    }
    return <CloudflareSignIn error={configurationError} onContinue={continueWithCloudflare} />;
  }
  const navigationSections = buildNavigationSections({
    section,
    technicianView,
    engineerView,
    productionView,
    qcView,
    session,
    canTechnicianPages: roleAccess.technicianPages,
    canProduction,
    canProductionManage,
    canQc,
    canQcAccess,
    canEngineer: Boolean(canEngineer),
    canManageUsers,
    selectTechnicianView,
    selectEngineerView,
    selectProductionView,
    selectQcView,
    selectAdminView,
  });

  const appContent = (
    <AppShell
      className="mwiAppShell"
      contentPadding={4}
      height="auto"
      variant="section"
      topNav={
        <TopNav
          label="Application header"
          startContent={<SidebarTrigger className="mwiSidebarTrigger" aria-label="Toggle sidebar" />}
          centerContent={
            <HStack gap={2} align="center" justify="center" wrap="nowrap" className="appBrandHeader">
              <img className="appBrandWordmark" src="/branding/ift-logo-black.avif" alt="Inspired Flight Technologies" />
              <img className="appBrandFavicon" src="/branding/inspired-flight-favicon.png" alt="" />
            </HStack>
          }
          endContent={
            <HStack gap={2} align="center" wrap="wrap" className="appAccountControls">
              {canEngineer && <Text type="supporting">{googleConnected ? connectedEmail ?? "Google connected" : "Google not connected"}</Text>}
              {canEngineer && (
                <AstryxButton
                  label={googleConnected ? "Google Connected" : "Sign in with Google"}
                  size="sm"
                  variant={googleConnected ? "primary" : "secondary"}
                  className={`googleConnectionButton ${googleConnected ? "googleConnectionButtonConnected" : "googleConnectionButtonDisconnected"}`}
                  onClick={() => void (googleConnected ? disconnectGoogle() : connectGoogle())}
                />
              )}
            </HStack>
          }
        />
      }
    >
      <div className="appContentStack">
        {configurationError && <Banner status="error" title={configurationError} isDismissable onDismiss={() => setConfigurationError(null)} />}
        <div>
          <PageErrorBoundary resetKey={`${path}${window.location.search}`}><Suspense fallback={<Text>Loading...</Text>}>
            {section === "technician" && (
              <TechnicianStation
                key={protectedAssemblyPath || protectedJobPath ? path : `technician-${technicianView}`}
                view={protectedAssemblyPath || protectedJobPath ? "instructions" : technicianView}
                session={session}
              />
            )}
            {section === "engineer" && canEngineer && <EngineerDashboard view={engineerView} timeAssemblyId={timeAssemblyId} />}
            {section === "production" && canProduction && <ProductionWorkflow session={session} view={productionView} />}
            {section === "qc" && canQcAccess && <QCDashboard session={session} />}
            {section === "admin" && canManageUsers && <ManageUsers />}
            {section === "engineer" && !canEngineer && <Banner status="warning" title="Access denied." />}
          </Suspense></PageErrorBoundary>
        </div>
      </div>
    </AppShell>
  );

  return (
    <TooltipProvider>
      <SidebarProvider className="mwiSidebarProvider" defaultOpen>
        <RoleNavigationSidebar
          sections={navigationSections}
          displayName={session.user?.displayName ?? "Signed in"}
          role={session.user?.role ?? "technician"}
          onSignOut={() => void logout()}
        />
        <SidebarInset className="mwiSidebarInset">{appContent}</SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
}

type EngineerView = "instructions" | "assemblies" | "qc-documents" | "acknowledgements" | "time" | "archived";
type ProductionView = "dashboard" | "available" | "my" | "assignment" | "priority" | "qc" | "history";
type QcView = "dashboard" | "documents";

type NavItemConfig = {
  label: string;
  icon: ReactNode;
  isSelected: boolean;
  onSelect: () => void;
};

type NavSectionConfig = {
  title: string;
  items: NavItemConfig[];
  isOpen: boolean;
};

type NavigationBuilderInput = {
  section: "technician" | "engineer" | "admin" | "production" | "qc";
  technicianView: "home" | "instructions" | "jobs" | "acknowledgements";
  engineerView: EngineerView;
  productionView: ProductionView;
  qcView: QcView;
  session: AuthSession;
  canTechnicianPages: boolean;
  canProduction: boolean;
  canProductionManage: boolean;
  canQc: boolean;
  canQcAccess: boolean;
  canEngineer: boolean;
  canManageUsers: boolean;
  selectTechnicianView: (view: "home" | "instructions" | "jobs" | "acknowledgements") => void;
  selectEngineerView: (view: EngineerView) => void;
  selectProductionView: (view: ProductionView) => void;
  selectQcView: (view: QcView) => void;
  selectAdminView: () => void;
};

function buildNavigationSections(input: NavigationBuilderInput): NavSectionConfig[] {
  const sections: NavSectionConfig[] = input.canTechnicianPages ? [
    {
      title: "Technician",
      isOpen: input.section === "technician",
      items: [
        { label: "Dashboard", icon: <Home />, isSelected: input.section === "technician", onSelect: () => input.selectTechnicianView("home") }
      ]
    }
  ] : [];

  if (input.canProduction) {
    sections.push({
      title: "Production",
      isOpen: input.section === "production",
      items: [
        { label: "Dashboard", icon: <Factory />, isSelected: input.section === "production", onSelect: () => input.selectProductionView("dashboard") }
      ]
    });
  }

  if (input.canQcAccess) {
    sections.push({
      title: "QC",
      isOpen: input.section === "qc",
      items: [
        { label: "Dashboard", icon: <ShieldCheck />, isSelected: input.section === "qc", onSelect: () => input.selectQcView("dashboard") }
      ]
    });
  }

  if (input.canEngineer) {
    sections.push({
      title: "Engineering",
      isOpen: input.section === "engineer" || input.section === "admin",
      items: [
        { label: "Dashboard", icon: <FileText />, isSelected: input.section === "engineer" && input.engineerView !== "time", onSelect: () => input.selectEngineerView("instructions") },
        { label: "Time Dashboard", icon: <Timer />, isSelected: input.section === "engineer" && input.engineerView === "time", onSelect: () => input.selectEngineerView("time") }
      ]
    });
  }

  if (input.canManageUsers) {
    sections.push({
      title: "Administration",
      isOpen: input.section === "admin",
      items: [
        { label: "Users", icon: <Users />, isSelected: input.section === "admin", onSelect: input.selectAdminView }
      ]
    });
  }

  return sections;
}

function engineerViewFromUrl(): EngineerView {
  const params = new URLSearchParams(window.location.search);
  const value = params.get("tab") ?? params.get("view");
  if (value === "assemblies" || value === "qc-documents" || value === "acknowledgements" || value === "time" || value === "archived") return value;
  return "instructions";
}

function technicianViewFromUrl(): "home" | "instructions" | "jobs" | "acknowledgements" {
  const params = new URLSearchParams(window.location.search);
  const value = params.get("tab") ?? params.get("view");
  if (value === "instructions" || value === "jobs" || value === "acknowledgements") return value;
  return "home";
}

function technicianViewHref(view: "home" | "instructions" | "jobs" | "acknowledgements") {
  return view === "home" ? "/technician" : `/technician?tab=${view}`;
}

export function isLegacyAuthenticationPath(pathname: string) {
  return pathname === "/login" || pathname === "/technician-login" || pathname === "/change-pin";
}

function canonicalizeDashboardQuery(pathname: string) {
  if (pathname !== "/" && pathname !== "/technician" && pathname !== "/engineering") return;
  const params = new URLSearchParams(window.location.search);
  const legacyView = params.get("view");
  if (!legacyView) return;
  params.delete("view");
  params.set("tab", legacyView);
  window.history.replaceState(null, "", `${pathname}?${params}`);
}

function RoleNavigationSidebar({
  sections,
  displayName,
  role,
  onSignOut
}: {
  sections: NavSectionConfig[];
  displayName: string;
  role: string;
  onSignOut: () => void;
}) {
  const { isMobile, setOpenMobile } = useSidebar();

  function selectItem(item: NavItemConfig) {
    item.onSelect();
    if (isMobile) setOpenMobile(false);
  }

  function signOut() {
    if (isMobile) setOpenMobile(false);
    onSignOut();
  }

  return (
    <Sidebar collapsible="icon" side="left" className="mwiSidebar">
      <SidebarHeader>
        <div className="mwiSidebarBrand">
          <img className="mwiSidebarLogo" src="/branding/inspired-flight-favicon.png" alt="" />
          <div className="mwiSidebarBrandText">
            <span className="mwiSidebarBrandName">MWI</span>
            <span className="mwiSidebarRole">{formatRole(role)}</span>
          </div>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {sections.filter((navSection) => navSection.items.length > 0).flatMap((navSection) =>
                navSection.items.map((item) => {
                  const label = item.label === "Dashboard" ? `${navSection.title} Dashboard` : item.label;
                  return (
                    <SidebarMenuItem key={`${navSection.title}-${item.label}`}>
                      <SidebarMenuButton
                        className="mwiSidebarMenuButton"
                        isActive={item.isSelected}
                        tooltip={label}
                        onClick={() => selectItem(item)}
                      >
                        {item.icon}
                        <span>{label}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton className="mwiSidebarMenuButton" tooltip="Sign Out" onClick={signOut}>
              <LogOut />
              <span>Sign Out</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <div className="mwiSidebarUser">{displayName}</div>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function formatRole(role: string) {
  if (role === "administrator") return "Engineer";
  return role.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function productionViewFromUrl(): ProductionView {
  const view = new URLSearchParams(window.location.search).get("view");
  const allowed: ProductionView[] = ["dashboard", "available", "my", "assignment", "priority", "qc", "history"];
  return allowed.includes(view as ProductionView) ? view as ProductionView : "dashboard";
}
