import fs from "node:fs";
import path from "node:path";

const [inputArg, outputArg] = process.argv.slice(2);
if (!inputArg) throw new Error("Usage: node scripts/summarize-browser-lifecycle.mjs <samples.json> [summary.json]");
const inputPath = path.resolve(inputArg);
const outputPath = path.resolve(outputArg ?? path.join(path.dirname(inputPath), "browser-lifecycle-summary.json"));
const samples = JSON.parse(fs.readFileSync(inputPath, "utf8"));
if (!Array.isArray(samples) || samples.length < 2) throw new Error("Browser lifecycle input must contain at least two samples.");

function linearTrend(items, selector) {
  const origin = new Date(items[0].timestamp).getTime();
  const points = items.map((item) => ({ x: (new Date(item.timestamp).getTime() - origin) / 3_600_000, y: Number(selector(item) ?? 0) }));
  const meanX = points.reduce((sum, item) => sum + item.x, 0) / points.length;
  const meanY = points.reduce((sum, item) => sum + item.y, 0) / points.length;
  const sxx = points.reduce((sum, item) => sum + (item.x - meanX) ** 2, 0);
  const sxy = points.reduce((sum, item) => sum + (item.x - meanX) * (item.y - meanY), 0);
  const slopePerHour = sxx > 0 ? sxy / sxx : 0;
  const values = points.map((item) => item.y);
  return { start: values[0], end: values.at(-1), min: Math.min(...values), max: Math.max(...values), slopePerHour };
}

const phases = Object.fromEntries([...new Set(samples.map((item) => item.phase))].map((phase) => {
  const items = samples.filter((item) => item.phase === phase);
  return [phase, {
    samples: items.length,
    canvases: linearTrend(items, (item) => item.canvases),
    renderedPages: linearTrend(items, (item) => item.renderedPages),
    activeWorkers: linearTrend(items, (item) => item.activeWorkers),
    activeObjectUrls: linearTrend(items, (item) => item.activeObjectUrls),
    activeListeners: linearTrend(items, (item) => item.activeListeners),
    jsHeapUsed: linearTrend(items, (item) => item.jsHeapUsed)
  }];
}));
const baseline = samples.find((item) => item.phase === "baseline") ?? samples[0];
const recovered = [...samples].reverse().find((item) => item.phase === "cooldown") ?? samples.at(-1);
const recoverySamples = samples.filter((item) => ["baseline", "continuation", "unmounted", "cooldown"].includes(item.phase));
const monotonicallyGrowing = ["canvases", "renderedPages", "activeWorkers", "activeObjectUrls", "activeListeners"].filter((key) => {
  const values = recoverySamples.map((item) => Number(item[key] ?? 0));
  return values.length > 2 && values.every((value, index) => index === 0 || value >= values[index - 1]) && values.at(-1) > values[0];
});
const summary = {
  inputPath,
  sampleCount: samples.length,
  cycleCount: Math.max(...samples.map((item) => Number(item.cycle ?? 0))),
  startedAt: samples[0].timestamp,
  finishedAt: samples.at(-1).timestamp,
  phases,
  totals: samples.at(-1).totals ?? null,
  recovery: {
    baseline,
    recovered,
    canvasDelta: recovered.canvases - baseline.canvases,
    renderedPageDelta: recovered.renderedPages - baseline.renderedPages,
    activeWorkerDelta: recovered.activeWorkers - baseline.activeWorkers,
    activeObjectUrlDelta: recovered.activeObjectUrls - baseline.activeObjectUrls,
    activeListenerDelta: recovered.activeListeners - baseline.activeListeners,
    jsHeapDelta: recovered.jsHeapUsed - baseline.jsHeapUsed
  },
  monotonicallyGrowing,
  passedResourceRecovery: monotonicallyGrowing.length === 0
    && recovered.canvases <= baseline.canvases
    && recovered.renderedPages <= baseline.renderedPages
    && recovered.activeWorkers <= baseline.activeWorkers + 1
    && recovered.activeObjectUrls <= baseline.activeObjectUrls
    && recovered.activeListeners <= baseline.activeListeners + 2
};
fs.writeFileSync(outputPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ outputPath, sampleCount: summary.sampleCount, cycleCount: summary.cycleCount, recovery: summary.recovery, monotonicallyGrowing, passedResourceRecovery: summary.passedResourceRecovery }, null, 2));
