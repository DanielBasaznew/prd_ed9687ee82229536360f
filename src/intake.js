import { worldCall, act } from "./gateway.js";
import { classify } from "./classify.js";
import { getTicket, searchIds, normOrder, escalate, replyAndSet, setStatus } from "./helpdesk.js";
import { handlers } from "./workflows.js";
import { requestApproval } from "./office.js";

const escalateTicket = escalate;

const MONEY_TYPES = new Set(["missing", "spoiled"]);
const cmpId = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true });
const byAge = (a, b) =>
  (a.createdAt && b.createdAt && String(a.createdAt) !== String(b.createdAt)
    ? String(a.createdAt).localeCompare(String(b.createdAt))
    : 0) || cmpId(a.id, b.id);

function finish(store, ticket, outcome, summary, status = "handled", mergedInto = null) {
  // A deferred ticket stays resumable: only final outcomes are stored as done.
  store.putTicket(ticket.id, outcome, summary, status === "deferred" ? "waiting" : "done", mergedInto);
  return { status, summary: summary.slice(0, 2000) };
}

async function findEarlierDuplicate(ticket, order, types) {
  const ids = new Set([...(await searchIds(order.id)), ...(order.customer ? await searchIds(order.customer) : [])]);
  ids.delete(ticket.id);
  const same = [];
  for (const id of ids) {
    const other = await getTicket(id);
    if (other.orderId !== ticket.orderId || other.mergedInto) continue;
    if (["closed"].includes(other.status)) continue;
    const o = classify(other.text);
    if (o.types.length && o.types.join() === types.join()) same.push(other);
  }
  if (!same.length) return null;
  const earliest = [ticket, ...same].sort(byAge)[0];
  return earliest.id === ticket.id ? null : earliest;
}

export async function handleTicketCreated(store, { payload, virtual_now }) {
  const ticketId = payload?.ticket_id;
  if (typeof ticketId !== "string" || !ticketId) return { status: "rejected", summary: "ticket.created needs payload.ticket_id (FR-1)." };

  const rec = store.getTicket(ticketId);
  if (rec && rec.status === "done") return { status: "handled", summary: rec.summary };

  const ticket = await getTicket(ticketId);
  if (ticket.mergedInto || ["solved", "closed"].includes(ticket.status)) {
    return finish(store, ticket, "skipped", `Ticket ${ticket.id} is already merged or handled; no action (FR-2, WF-1, NFR-1).`);
  }
  ticket.orderId = ticket.orderId ?? payload.order_id ?? null;
  const escalateTo = async (reason, rules) => {
    await escalate(store, ticket, reason, rules);
    return finish(store, ticket, "escalated", `Escalated ticket ${ticket.id} to staff: ${reason}. No business action taken (${rules.join(", ")}).`);
  };

  if (!ticket.orderId) return escalateTo("no order id on the ticket", ["FR-16", "AC-16"]);
  if (payload.order_id && payload.order_id !== ticket.orderId) {
    return escalateTo("order id in the delivery differs from the ticket's", ["FR-16", "SEC-3"]);
  }

  const order = normOrder(await worldCall("orders_get", { order_id: ticket.orderId }), ticket.orderId);
  if (!order.customer || order.customer !== ticket.customer) {
    return escalateTo("the order does not belong to the ticket's customer", ["FR-16", "SEC-3", "AC-16"]);
  }

  const c = classify(ticket.text);
  const dup = c.types.length === 1 ? await findEarlierDuplicate(ticket, order, c.types) : null;
  if (dup) {
    await act(store, "helpdesk_merge", { ticket_id: ticket.id, into_ticket_id: dup.id }, ["merge", ticket.id, dup.id]);
    return finish(store, ticket, "merged", `Merged duplicate ticket ${ticket.id} into earlier ticket ${dup.id}; no reply sent on the merged ticket (FR-2, BR-7, AC-1).`, "handled", dup.id);
  }

  if (c.safety) return escalateTo("safety or allergy complaint", ["FR-16", "AC-16"]);
  if (c.types.length === 0) return escalateTo(c.injected ? "request unclear (text tried to instruct the desk; treated as data)" : "request type unclear or unknown", ["FR-16", "S-5", "O-4", "SEC-1", "AC-15"]);
  if (c.types.length > 1) return escalateTo(`mixed or conflicting requests (${c.types.join(", ")})`, ["FR-16", "AC-16"]);
  const type = c.types[0];
  if (MONEY_TYPES.has(type) && (order.finalSale || order.giftCard)) {
    return escalateTo(`${type} claim on a ${order.finalSale ? "final_sale" : "gift_card"} order`, ["BR-9", "AC-17"]);
  }
  if (!handlers[type]) return escalateTo(`no automatic workflow for ${type}`, ["FR-16", "S-5"]);

  const ctx = buildCtx(store, ticket, order, type, virtual_now, payload);
  if (isOffice(order.customer)) {
    // BR-6, FR-10: office refunds, credits and changes wait for approval before anything executes.
    const gated = await requestApproval(store, ctx);
    if (gated) return finish(store, ticket, "awaiting-approval", gated.summary, "deferred");
  }
  return runHandler(store, ctx);
}

export const isOffice = (customer) => typeof customer === "string" && customer.startsWith("office-");

/** Builds the context a type workflow runs with; also used when a stored action is executed after approval. */
export function buildCtx(store, ticket, order, type, virtual_now, payload) {
  const state = { status: ticket.status };
  let subscription;
  const escalate = async (reason, rules) => {
    await escalateTicket(store, ticket, reason, rules);
    return finish(store, ticket, "escalated", `Escalated ticket ${ticket.id} to staff: ${reason}. No business action taken (${rules.join(", ")}).`);
  };
  return {
    store, ticket, order, type, virtual_now, payload,
    getSubscription: async () => subscription ??= await worldCall("orders_get_subscription", { subscription_id: order.subscriptionId }),
    reply: (tag, body, status) => replyAndSet(store, ticket, tag, body, status, state),
    setStatus: (status) => setStatus(store, ticket, status, state),
    escalate,
  };
}

export async function runHandler(store, ctx) {
  const { ticket, type } = ctx;
  const out = await handlers[type](ctx);
  // A ticket waiting for the customer (e.g. a photo) stays resumable when it is re-delivered.
  const res = finish(store, ticket, out.outcome ?? type, out.summary, out.status ?? "handled");
  if (out.waiting) store.putTicket(ticket.id, out.outcome ?? type, out.summary, "waiting");
  return res;
}
