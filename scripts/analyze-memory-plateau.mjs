import fs from "node:fs";
import path from "node:path";

const reportDir = path.resolve(process.argv[2] ?? "");
if (!reportDir || !fs.existsSync(reportDir)) {
  throw new Error("Usage: node scripts/analyze-memory-plateau.mjs <load-report-directory>");
}

const summary = JSON.parse(fs.readFileSync(path.join(reportDir, "summary.json"), "utf8"));
const metrics = fs.readFileSync(path.join(reportDir, "server-metrics.jsonl"), "utf8")
  .trim()
  .split(/\r?\n/)
  .filter(Boolean)
  .map((line) => JSON.parse(line));

function regression(points, readValue) {
  if (points.length < 3) return null;
  const x0 = Date.parse(points[0].timestamp) / 1000;
  const xs = points.map((point) => Date.parse(point.timestamp) / 1000 - x0);
  const ys = points.map(readValue);
  const xMean = xs.reduce((sum, value) => sum + value, 0) / xs.length;
  const yMean = ys.reduce((sum, value) => sum + value, 0) / ys.length;
  const sxx = xs.reduce((sum, value) => sum + (value - xMean) ** 2, 0);
  const slope = sxx === 0 ? 0 : xs.reduce((sum, value, index) => sum + (value - xMean) * (ys[index] - yMean), 0) / sxx;
  const predicted = xs.map((value) => yMean + slope * (value - xMean));
  const residual = ys.reduce((sum, value, index) => sum + (value - predicted[index]) ** 2, 0);
  const total = ys.reduce((sum, value) => sum + (value - yMean) ** 2, 0);
  const standardError = xs.length > 2 && sxx > 0 ? Math.sqrt((residual / (xs.length - 2)) / sxx) : 0;
  return {
    sampleCount: points.length,
    startMiB: ys[0] / 1024 / 1024,
    endMiB: ys.at(-1) / 1024 / 1024,
    slopeMiBPerHour: slope * 3600 / 1024 / 1024,
    rSquared: total === 0 ? 0 : 1 - residual / total,
    tStatistic: standardError === 0 ? null : slope / standardError
  };
}

const stages = summary.stageAnalysis.map((stage) => {
  const start = Date.parse(stage.startedAt);
  const end = Date.parse(stage.finishedAt);
  const midpoint = start + (end - start) / 2;
  const latterHalf = metrics.filter((point) => {
    const timestamp = Date.parse(point.timestamp);
    return timestamp >= midpoint && timestamp <= end;
  });
  return {
    name: stage.name,
    latterHalf: {
      rss: regression(latterHalf, (point) => point.memory.rss),
      heapUsed: regression(latterHalf, (point) => point.memory.heapUsed)
    }
  };
});

const output = {
  runId: summary.runId,
  method: "ordinary least squares over the latter half of each stage",
  stages
};
const outputPath = path.join(reportDir, "memory-plateau-summary.json");
fs.writeFileSync(outputPath, JSON.stringify(output, null, 2));
console.log(outputPath);
