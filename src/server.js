import http from "node:http";
import { pathToFileURL } from "node:url";
import { openStore } from "./db.js";
import { Outage, isTransient } from "./gateway.js";
import { handleTicketCreated } from "./intake.js";
import { handleApprovalDecided, handleRefundSettled } from "./office.js";
import { handlePackingReport } from "./report.js";

const KINDS = {
  "ticket.created": handleTicketCreated,
  "approval.decided": handleApprovalDecided,
  "refund.settled": handleRefundSettled,
  "schedule.packing_report": handlePackingReport,
};

export function createApp(stateDir = process.env.PRODUCT_STATE_DIR ?? "./state") {
  const store = openStore(stateDir);
  let chain = Promise.resolve(); // deliveries are processed one at a time

  async function deliver(msg) {
    const { request_id, kind } = msg ?? {};
    if (typeof request_id !== "string" || !request_id || typeof kind !== "string") {
      return [400, { status: "rejected", summary: "Malformed delivery: request_id and kind are required (NFR-3)." }];
    }
    const prior = store.getResponse(request_id);
    if (prior) return [200, prior];
    const handler = KINDS[kind];
    let body;
    if (!handler) {
      body = { status: "rejected", summary: `Unknown delivery kind "${kind.slice(0, 80)}"; nothing changed (NFR-3, AC-12).` };
    } else {
      try {
        body = await handler(store, msg);
      } catch (e) {
        // Outage or unconfirmed outcome: claim nothing, store nothing, let the delivery be retried.
        const known = e instanceof Outage || isTransient(e);
        console.error(`deliver ${kind} failed: ${known ? "service unavailable" : "error"} ${String(e?.message ?? e).slice(0, 200)}`);
        return [503, { error: "service_unavailable" }];
      }
    }
    store.putResponse(request_id, body);
    return [200, body];
  }

  const server = http.createServer((req, res) => {
    const send = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    const url = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && url === "/health") return send(200, { status: "ok", version: process.env.PRODUCT_VERSION ?? "dev" });
    if (req.method === "POST" && url === "/deliver") {
      let raw = "";
      req.on("data", (d) => { raw += d; });
      req.on("end", () => {
        let msg;
        try { msg = JSON.parse(raw); } catch { return send(400, { status: "rejected", summary: "Body is not valid JSON." }); }
        chain = chain.then(() => deliver(msg)).then(([c, b]) => send(c, b), () => send(503, { error: "service_unavailable" }));
      });
      return;
    }
    send(404, { error: "not_found" });
  });
  server.on("close", () => store.close());
  return { server, store };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server } = createApp();
  server.listen(Number(process.env.PORT ?? 0), "127.0.0.1");
}
