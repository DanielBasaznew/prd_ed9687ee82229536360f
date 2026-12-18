import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** In-memory fake world gateway; records every call. */
export async function startWorld(data) {
  const calls = [];
  const done = new Map();
  const world = { calls, data, fail: null, seq: 0 };
  const STATE = new Set(["teamchat_request_approval", "kitchen_file_packing_report", "helpdesk_merge", "helpdesk_reply", "helpdesk_set_status", "teamchat_post", "payments_refund", "payments_issue_credit", "subscription_skip", "subscription_pause", "subscription_cancel", "subscription_swap", "orders_update_address"]);
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      const { tool, args, facts } = JSON.parse(raw || "{}");
      const send = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      calls.push({ tool, args, facts, auth: req.headers.authorization });
      if (world.fail && world.fail(tool, args)) return send({ ok: false, error: { code: "unavailable", message: "down" } });
      const key = STATE.has(tool) ? JSON.stringify([tool, facts]) : null;
      if (key && done.has(key)) return send({ ok: true, result: done.get(key) });
      let result;
      if (tool === "helpdesk_get_ticket") result = data.tickets[args.ticket_id];
      else if (tool === "helpdesk_search") result = { ticket_ids: Object.values(data.tickets).filter((t) => t.order_id === args.query || t.customer === args.query).map((t) => t.id) };
      else if (tool === "teamchat_request_approval") result = { approval_id: `appr-${++world.seq}` };
      else if (tool === "teamchat_get_approval") result = data.approvals?.[args.approval_id];
      else if (tool === "orders_get") result = data.orders[args.order_id];
      else if (tool === "kitchen_get_cutoffs" && data.cutoffs) result = data.cutoffs;
      else if (tool === "orders_get_subscription" && data.subs) result = data.subs[args.subscription_id];
      else if (tool === "payments_get" && data.payments) result = data.payments[args.order_id];
      else result = { done: true };
      if (result === undefined) return send({ ok: false, error: { code: "not_found", message: "no" } });
      if (key) done.set(key, result);
      if (tool === "helpdesk_set_status") data.tickets[args.ticket_id].status = args.status;
      if (tool === "helpdesk_merge") data.tickets[args.ticket_id].merged_into = args.into_ticket_id;
      send({ ok: true, result });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  world.url = `http://127.0.0.1:${server.address().port}`;
  world.close = () => new Promise((r) => server.close(r));
  world.writes = () => calls.filter((c) => c.facts);
  return world;
}

export async function startProduct(world) {
  process.env.WORLD_GATEWAY_URL = world.url;
  process.env.WORLD_GATEWAY_TOKEN = "secret-token-xyz";
  process.env.WORLD_RETRY_DELAY_MS = "1";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "larkspur-"));
  const { createApp } = await import("../src/server.js");
  const app = createApp(dir);
  await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (body) => {
    const r = await fetch(base + "/deliver", { method: "POST", body: JSON.stringify(body) });
    return { code: r.status, body: await r.json() };
  };
  const close = () => new Promise((r) => app.server.close(r));
  return { post, base, close, dir, store: app.store };
}

export const ticket = (id, over = {}) => ({ id, customer: "cust-1", order_id: "ord-1", status: "open", text: "Please cancel my subscription", created_at: `2026-12-18T10:0${id.slice(-1)}:00Z`, ...over });
export const delivery = (rid, tid, oid = "ord-1") => ({ request_id: rid, kind: "ticket.created", virtual_now: "2026-12-18T10:00:00Z", payload: { ticket_id: tid, order_id: oid }, attempt: 1 });
