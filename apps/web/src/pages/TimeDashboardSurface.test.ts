import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AssemblyTimeDetailContent, formatAnalyticsDuration, formatPassFailRatio, normalizeAssemblyQuality } from "./TimeDashboard";
import type { AssemblyTimeDetail, TimeAssemblyQuality } from "../types/domain";

const source = readFileSync(fileURLToPath(new URL("./TimeDashboard.tsx", import.meta.url)), "utf8");
const styles = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");
(globalThis as typeof globalThis & { React: typeof React }).React = React;

test("Time Dashboard exposes the approved neutral analytics sections without Products or leaderboards", () => {
  for (const section of [
    "AVG TECH LABOR",
    "AVG QC LABOR",
    "AVG TOTAL LABOR",
    "ACTIVE LABOR LOGGED",
    "Average Build Labor Over Time",
    "Labor Distribution",
    "Assembly Performance",
    "Build Time Distribution",
    "Labor by Team",
    "QC Performance",
    "Quality Statistics",
    "Technician Quality",
    "QC Outcomes",
    "Employee Labor Summary",
    "Recent Completed Jobs"
  ]) assert.match(source, new RegExp(section));
  assert.doesNotMatch(source, /Top Employees|leaderboard|Final Product|Products/);
});

test("quality statistics expose technician failures and QC decisions without score language", () => {
  for (const column of ["Failed", "Failures", "Fails/Job", "Fails/Hour", "Reviewer", "Pass %", "Fail %"]) {
    assert.match(source, new RegExp(column.replace("/", "\\/")));
  }
  assert.match(source, /No technician results/);
  assert.match(source, /No QC reviewer results/);
  assert.doesNotMatch(source, /quality score|ranking|performance score/i);
});

test("dashboard data lists are searchable and capped with pagination", () => {
  for (const search of ["Search assemblies", "Search technicians", "Search QC reviewers", "Search employees", "Search completed jobs"]) {
    assert.match(source, new RegExp(search));
  }
  assert.match(source, /TABLE_PAGE_SIZE = 5/);
  assert.match(source, /function TablePager/);
});

test("static analytics durations are human readable and distinguish missing data", () => {
  assert.equal(formatAnalyticsDuration(null), "—");
  assert.equal(formatAnalyticsDuration(2538), "42m 18s");
  assert.equal(formatAnalyticsDuration(3930), "1h 05m");
  assert.equal(formatAnalyticsDuration(34980, true), "9h 43m");
  assert.equal(formatAnalyticsDuration(348476), "96h 48m");
});

test("sparse datasets use compact intentional states", () => {
  assert.match(source, /More completed jobs are needed to establish a labor trend/);
  assert.match(source, /More completed builds are needed to show build-time consistency/);
  assert.match(source, /No team-level labor data is available for the selected filters/);
  assert.match(source, /No completed QC reviews in this period/);
});

test("assembly page timing is available only through the per-assembly drill-down", () => {
  assert.match(source, /View More/);
  assert.match(source, /Page Time/);
  assert.match(source, /averageActiveViewingSeconds/);
  assert.match(source, /<AppSection[^>]+title="Page Time/);
});

test("exactly five dashboard KPI cards omit decorative bars and center the two-card second row", () => {
  assert.equal(source.match(/<MetricCard\b/g)?.length, 5);
  assert.doesNotMatch(styles, /\.time-metric-card::before/);
  assert.match(styles, /\.time-kpi-grid[\s\S]*grid-template-columns:\s*repeat\(6,/);
  assert.match(styles, /\.time-metric-card:nth-child\(4\)[\s\S]*grid-column:\s*2 \/ span 2/);
  assert.match(styles, /\.time-metric-card:nth-child\(5\)[\s\S]*grid-column:\s*4 \/ span 2/);
});

test("assembly View More includes compact historical QC and IPQC quality metrics", () => {
  for (const label of ["Total Passes", "Total Fails", "Pass / Fail Ratio", "Pass Rate", "No review data"]) {
    assert.match(source, new RegExp(label.replace("/", "\\/")));
  }
  const quality: TimeAssemblyQuality = {
    passes: 4,
    fails: 3,
    totalReviews: 7,
    passRate: 57.1,
    passFailRatio: { passes: 4, fails: 3 },
    ipqc: { passes: 2, fails: 1 },
    finalQc: { passes: 2, fails: 2 }
  };
  assert.equal(formatPassFailRatio(quality), "4 : 3");
  assert.equal(formatPassFailRatio({ ...quality, passes: 0, fails: 0, totalReviews: 0, passRate: null, passFailRatio: { passes: 0, fails: 0 } }), "—");
});

function detailFixture(overrides: Partial<AssemblyTimeDetail> = {}): AssemblyTimeDetail {
  return {
    summary: {
      instructionId: "11111111-1111-4111-8111-111111111111",
      assemblyNumber: "ASM-100",
      instructionName: "Rotor Assembly",
      completedJobCount: 1,
      activeJobCount: 0,
      abandonedJobCount: 0,
      averageCompletedJobSeconds: 600,
      maximumCompletedJobSeconds: 600,
      averageActiveViewingSeconds: 120,
      mostRecentCompletedAt: "2026-08-15T12:00:00.000Z",
      insufficientData: true
    },
    quality: {
      passes: 2,
      fails: 2,
      totalReviews: 4,
      passRate: 50,
      passFailRatio: { passes: 2, fails: 2 },
      ipqc: { passes: 1, fails: 1 },
      finalQc: { passes: 1, fails: 1 }
    },
    minimumCompletedJobSeconds: 600,
    pageSummary: [{ pageNumber: 1, averageActiveViewingSeconds: 120, maximumActiveViewingSeconds: 120, totalActiveViewingSeconds: 120, viewedJobCount: 1, completedJobViewPercent: 100, pdfGenerationId: "publication", insufficientData: true }],
    technicianSummary: [{ technicianUserId: "tech-1", technicianName: "Test Technician", completedJobCount: 1, averageCompletedJobSeconds: 600, averageActiveViewingSeconds: 120 }],
    recentJobs: [],
    ...overrides
  };
}

test("assembly detail renders actual timing, technician, and historical quality content", () => {
  const html = renderToStaticMarkup(React.createElement(AssemblyTimeDetailContent, { detail: detailFixture(), analytics: null }));
  for (const content of ["ASM-100 Assembly Analytics", "Rotor Assembly", "Total Passes", ">2<", "Total Fails", "2 : 2", "50.0%", "Test Technician", "Page Time"]) {
    assert.match(html, new RegExp(content));
  }
});

test("assembly detail safely renders zero reviews, zero jobs, missing QC, and empty timing", () => {
  const sparse = detailFixture({
    summary: { ...detailFixture().summary, completedJobCount: 0, averageCompletedJobSeconds: null, averageActiveViewingSeconds: null },
    quality: undefined as never,
    minimumCompletedJobSeconds: null,
    pageSummary: [],
    technicianSummary: []
  });
  const html = renderToStaticMarkup(React.createElement(AssemblyTimeDetailContent, { detail: sparse, analytics: null }));
  assert.match(html, /No review data/);
  assert.match(html, /No completed timing analytics/);
  assert.match(html, /No page timing data/);
  assert.equal(formatPassFailRatio(normalizeAssemblyQuality(undefined)), "—");
});

test("detail route has controlled loading, API error, not-found, retry, and back states", () => {
  for (const content of ["Loading assembly analytics", "Unable to load assembly analytics", "Assembly not found", "Retry", "Back to Time Dashboard"]) {
    assert.match(source, new RegExp(content));
  }
  assert.match(source, /window\.history\.pushState\(null, "", next\)/);
  assert.match(source, /window\.dispatchEvent\(new PopStateEvent\("popstate"\)\)/);
});
