import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

/** Durable state: request replay store, business-action ledger, ticket records. */
export function openStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "desk.sqlite"));
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS responses (request_id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ledger (key TEXT PRIMARY KEY, tool TEXT NOT NULL, result TEXT NOT NULL, week TEXT, kind TEXT);
    CREATE TABLE IF NOT EXISTS tickets (ticket_id TEXT PRIMARY KEY, outcome TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL, merged_into TEXT);
    CREATE TABLE IF NOT EXISTS changes (week TEXT NOT NULL, kind TEXT NOT NULL, ticket_id TEXT NOT NULL, detail TEXT, PRIMARY KEY (week, kind, ticket_id));
  `);
  const q =(sql) => db.prepare(sql);
  const s = {
    getResp: q("SELECT body FROM responses WHERE request_id = ?"),
    putResp: q("INSERT OR IGNORE INTO responses (request_id, body) VALUES (?, ?)"),
    getLedger: q("SELECT result FROM ledger WHERE key = ?"),
    putLedger: q("INSERT OR IGNORE INTO ledger (key, tool, result, week, kind) VALUES (?, ?, ?, ?, ?)"),
    getTicket: q("SELECT * FROM tickets WHERE ticket_id = ?"),
    putTicket: q("INSERT OR REPLACE INTO tickets (ticket_id, outcome, summary, status, merged_into) VALUES (?, ?, ?, ?, ?)"),
  };
  return {
    db,
    getResponse(id) { const r = s.getResp.get(id); return r ? JSON.parse(r.body) : null; },
    putResponse(id, body) { s.putResp.run(id, JSON.stringify(body)); },
    getLedger(key) { const r = s.getLedger.get(key); return r ? JSON.parse(r.result) : undefined; },
    putLedger(key, tool, result, week = null, kind = null) {
      s.putLedger.run(key, tool, JSON.stringify(result ?? null), week, kind);
    },
    getTicket(id) { return s.getTicket.get(id) ?? null; },
    putTicket(id, outcome, summary, status = "done", mergedInto = null) {
      s.putTicket.run(id, outcome, summary, status, mergedInto);
    },
    /** Per-ISO-week change log (skips, pauses, cancels, swaps, address changes) for the packing report. */
    addChange(week, kind, ticketId, detail = "") {
      q("INSERT OR IGNORE INTO changes (week, kind, ticket_id, detail) VALUES (?, ?, ?, ?)").run(week, kind, ticketId, detail);
    },
    getChanges(week) {
      return q("SELECT week, kind, ticket_id, detail FROM changes WHERE week = ? ORDER BY kind, ticket_id").all(week);
    },
    close() { try { db.close(); } catch { /* already closed */ } },
  };
}
