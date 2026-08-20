import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Card as AstryxCard } from "@astryxdesign/core/Card";
import { EmptyState as AstryxEmptyState } from "@astryxdesign/core/EmptyState";
import { Toolbar } from "@astryxdesign/core/Toolbar";

type PageLayoutProps = {
  children: ReactNode;
};

const viteEnv = (
  import.meta as ImportMeta & {
    env?: {
      VITE_APP_ENV?: string;
    };
  }
).env;

const isDemoEnvironment = viteEnv?.VITE_APP_ENV === "demo";

type PageHeaderProps = {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
};

export function PageLayout({ children }: PageLayoutProps) {
  return (
    <div className="page-layout">
      {isDemoEnvironment ? <div className="demo-environment-banner">DEMO ENVIRONMENT - DATA MAY BE RESET</div> : null}
      {children}
    </div>
  );
}

export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="page-header">
      <div className="page-heading">
        <PageTitle>{title}</PageTitle>
        {description ? <p className="page-description">{description}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 className="page-title">{children}</h1>;
}

export function PageTabs({ children }: { children: ReactNode }) {
  return <div className="page-tabs">{children}</div>;
}

export function PageToolbar({ children }: { children: ReactNode }) {
  return <Toolbar className="page-toolbar" label="Page tools" startContent={children} />;
}

export function PageContent({ children }: { children: ReactNode }) {
  return <main className="page-content">{children}</main>;
}

export function DataTableShell({ children, className = "" }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    root.querySelectorAll("table").forEach((table) => {
      const headers = Array.from(table.querySelectorAll("thead th")).map((cell) => cell.textContent?.trim() ?? "");
      table.querySelectorAll("tbody tr").forEach((row) => {
        Array.from(row.children).forEach((cell, index) => {
          if (cell instanceof HTMLElement && headers[index]) cell.dataset.label = headers[index];
        });
      });
    });
  });

  return <div ref={ref} className={`data-table-shell ${className}`.trim()}>{children}</div>;
}

export function EmptyState({ children }: { children: ReactNode }) {
  const text = typeof children === "string" ? children : undefined;
  return (
    <div className="empty-state">
      <AstryxEmptyState isCompact title={text ?? "Nothing to show"} />
      {text ? null : children}
    </div>
  );
}

export function StatusBadge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "success" | "warning" | "danger" | "blue" | "green" | "orange" | "purple" }) {
  const variant = tone === "danger" ? "error" : tone;
  return <Badge className={`status-badge status-badge-${tone}`} variant={variant} label={children} />;
}

export function AppSection({ title, description, actions, children, className = "" }: { title?: string; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`app-section ${className}`.trim()}>
      {(title || description || actions) && (
        <div className="app-section-header">
          <div>
            {title ? <h2 className="app-section-title">{title}</h2> : null}
            {description ? <p className="app-section-description">{description}</p> : null}
          </div>
          {actions ? <div className="app-section-actions">{actions}</div> : null}
        </div>
      )}
      <div className="app-section-content">{children}</div>
    </section>
  );
}

export function AppCard({ children, className = "", muted = false }: { children: ReactNode; className?: string; muted?: boolean }) {
  return <AstryxCard className={`app-card ${className}`.trim()} variant={muted ? "muted" : "default"} elevation="none" padding={4}>{children}</AstryxCard>;
}

export function AppEmptyState({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return <AstryxEmptyState className="app-empty-state" isCompact title={title} description={description} actions={actions} />;
}
