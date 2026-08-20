import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { env } from "../config/env.js";
import { migrate } from "./schema.js";

let connection: Database.Database | null = null;

export function getDb() {
  if (!connection) {
    fs.mkdirSync(path.dirname(env.databasePath), { recursive: true });
    connection = new Database(env.databasePath);
    migrate(connection);
  }

  return connection;
}

export function closeDb() {
  if (!connection) return false;
  connection.close();
  connection = null;
  return true;
}
