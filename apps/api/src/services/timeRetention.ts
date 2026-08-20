import { env } from "../config/env.js";
import { TimeRepository } from "../db/repository.js";
import { purgeExpiredSessions } from "./sqliteSessionStore.js";
import { redactSensitiveText } from "./securityPerimeter.js";

let running = false;

export function runTimeRetentionCleanup() {
  if (running) return null;
  running = true;
  try {
    const timeData = new TimeRepository().cleanupExpiredTimeData(env.TIME_DATA_RETENTION_DAYS);
    const expiredSessionsRemoved = purgeExpiredSessions();
    return { ...timeData, expiredSessionsRemoved };
  } finally {
    running = false;
  }
}

export function scheduleTimeRetentionCleanup() {
  const dayMs = 24 * 60 * 60 * 1000;
  const timer = setInterval(() => {
    try {
      runTimeRetentionCleanup();
    } catch (error) {
      console.warn("Time retention cleanup failed", { message: redactSensitiveText(error) });
    }
  }, dayMs);
  timer.unref();
  return timer;
}
