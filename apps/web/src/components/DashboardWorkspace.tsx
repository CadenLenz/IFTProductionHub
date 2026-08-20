import { Tab, Tabs } from "@mui/material";
import type { ReactElement } from "react";

export type DashboardTabItem<T extends string> = {
  value: T;
  label: string;
  icon?: ReactElement;
};

export function DashboardTabs<T extends string>({ label, value, items, onChange, className = "" }: {
  label: string;
  value: T;
  items: DashboardTabItem<T>[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <nav className={`dashboard-tabs ${className}`.trim()} aria-label={label}>
      <Tabs
        className="engineering-section-tabs"
        value={value}
        onChange={(_event, nextValue: T) => onChange(nextValue)}
        variant="scrollable"
        scrollButtons="auto"
      >
        {items.map((item) => <Tab key={item.value} value={item.value} label={item.label} icon={item.icon} />)}
      </Tabs>
    </nav>
  );
}
