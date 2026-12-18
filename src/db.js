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
    CREATE TABLE IF NOT EXISTS pending (approval_id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, order_id TEXT NOT NULL, type TEXT NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL, payload TEXT);
    CREATE TABLE IF NOT EXISTS refunds (refund_id TEXT PRIMARY KEY, order_id TEXT, amount INTEGER, settled INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS reports (week TEXT PRIMARY KEY, summary TEXT);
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
    /** Pending office approvals: approval_id -> stored action (status pending/executed/rejected). */
    getPending(id) { return q("SELECT * FROM pending WHERE approval_id = ?").get(id) ?? null; },
    getPendingByTicket(ticketId) { return q("SELECT * FROM pending WHERE ticket_id = ?").get(ticketId) ?? null; },
    putPending(id, ticketId, orderId, type, amount, payload) {
      q("INSERT OR IGNORE INTO pending (approval_id, ticket_id, order_id, type, amount, status, payload) VALUES (?, ?, ?, ?, ?, 'pending', ?)")
        .run(id, ticketId, orderId, type, amount, JSON.stringify(payload ?? {}));
    },
    setPendingStatus(id, status) { q("UPDATE pending SET status = ? WHERE approval_id = ?").run(status, id); },
    /** Marks a refund settled; returns true only the first time. */
    settleRefund(id, orderId, amount) {
      const row = q("SELECT settled FROM refunds WHERE refund_id = ?").get(id);
      if (row?.settled) return false;
      if (row) q("UPDATE refunds SET settled = 1 WHERE refund_id = ?").run(id);
      else q("INSERT INTO refunds (refund_id, order_id, amount, settled) VALUES (?, ?, ?, 1)").run(id, orderId ?? null, Number.isInteger(amount) ? amount : null);
      return true;
    },
    getReport(week) { return q("SELECT * FROM reports WHERE week = ?").get(week) ?? null; },
    putReport(week, summary) { q("INSERT OR IGNORE INTO reports (week, summary) VALUES (?, ?)").run(week, summary); },
    close() { try { db.close(); } catch { /* already closed */ } },
  };
}
