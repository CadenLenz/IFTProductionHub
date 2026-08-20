import session from "express-session";
import { getDb } from "../db/database.js";

function expiryFromSession(value: session.SessionData) {
  const expires = value.cookie?.expires;
  return expires ? new Date(expires).getTime() : Date.now() + 8 * 60 * 60 * 1000;
}

export function purgeExpiredSessions(limit = 5_000, now = Date.now()) {
  return getDb()
    .prepare(
      `DELETE FROM app_sessions
       WHERE sid IN (
         SELECT sid FROM app_sessions WHERE expires_at <= ? ORDER BY expires_at LIMIT ?
       )`
    )
    .run(now, Math.max(1, Math.floor(limit))).changes;
}

export class SqliteSessionStore extends session.Store {
  constructor() {
    super();
    purgeExpiredSessions(1_000);
  }

  get(sid: string, callback: (err: unknown, session?: session.SessionData | null) => void) {
    try {
      const row = getDb().prepare("SELECT session_json as sessionJson, expires_at as expiresAt FROM app_sessions WHERE sid = ?").get(sid) as { sessionJson: string; expiresAt: number } | undefined;
      if (!row || row.expiresAt <= Date.now()) {
        if (row) getDb().prepare("DELETE FROM app_sessions WHERE sid = ?").run(sid);
        callback(null, null);
        return;
      }
      callback(null, JSON.parse(row.sessionJson) as session.SessionData);
    } catch (error) {
      callback(error);
    }
  }

  set(sid: string, value: session.SessionData, callback?: (err?: unknown) => void) {
    try {
      getDb()
        .prepare(
          `INSERT INTO app_sessions (sid, session_json, expires_at)
           VALUES (?, ?, ?)
           ON CONFLICT(sid) DO UPDATE SET
             session_json = excluded.session_json,
             expires_at = excluded.expires_at`
        )
        .run(sid, JSON.stringify(value), expiryFromSession(value));
      callback?.();
    } catch (error) {
      callback?.(error);
    }
  }

  destroy(sid: string, callback?: (err?: unknown) => void) {
    try {
      getDb().prepare("DELETE FROM app_sessions WHERE sid = ?").run(sid);
      callback?.();
    } catch (error) {
      callback?.(error);
    }
  }

  touch(sid: string, value: session.SessionData, callback?: () => void) {
    getDb().prepare("UPDATE app_sessions SET expires_at = ? WHERE sid = ?").run(expiryFromSession(value), sid);
    callback?.();
  }
}
