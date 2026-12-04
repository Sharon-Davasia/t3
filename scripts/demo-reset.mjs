// Demo-day reset: clears runs/tasks/approvals/schedule history + usage events,
// keeps agents, skills, memory files, connections and the /demos evidence.
// Usage: pnpm demo:reset -- --confirm
import { createClient } from "@libsql/client";
import { readFileSync, existsSync } from "node:fs";

// Minimal .env loader (no dependency): only OPENCREWBOT_DATA_DIR is needed.
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split(String.fromCharCode(10))) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
  }
}
if (!process.argv.includes("--confirm")) {
  console.log("This wipes runs/tasks/approvals/schedules/usage history. Re-run with `pnpm demo:reset -- --confirm` to proceed.");
  process.exit(0);
}
const url = `file:${process.env.OPENCREWBOT_DATA_DIR || "./data"}/opencrewbot.db`;
const db = createClient({ url });
for (const table of ["runs", "tasks", "approvals", "schedules", "usage_events", "audit_log"]) {
  await db.execute(`DELETE FROM ${table}`);
  console.log("cleared", table);
}
console.log("Demo-day reset done. Agents, rooms, skills, memory files and /demos untouched.");
process.exit(0);
