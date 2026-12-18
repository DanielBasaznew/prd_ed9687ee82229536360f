// Office approval flow (BR-6, FR-10, FR-11, WF-4) and refund settlement (FR-12).
import { worldCall, act, Outage } from "./gateway.js";
import { findMeal } from "./complaints.js";
import { getTicket, normOrder, replyAndSet } from "./helpdesk.js";
import { swapWouldConflict } from "./changes.js";
import { buildCtx, runHandler } from "./intake.js";

export const OFFICE_CHANNEL = "#office-orders";

/**
 * For an office order: request approval, store the pending action and return { summary } (deferred).
 * Returns null when nothing needs approval (no money or change moves, e.g. a photo request or an escalation).
 */
export async function requestApproval(store, ctx) {
  const { ticket, order, type } = ctx;
  const existing = store.getPendingByTicket(ticket.id);
  if (existing) return { summary: `Approval ${existing.approval_id} already requested for ${ticket.id}; waiting (BR-6, FR-10).` };
  if (type === "swap" && await swapWouldConflict(ctx)) return null; // refusal moves nothing (BR-3)
  let amount = 0;
  if (type === "missing" || type === "spoiled") {
    if (type === "spoiled" && !ticket.hasPhoto) return null; // only asks for a photo, no money moves
    const meal = await findMeal(ctx);
    if (!meal) return null; // the workflow escalates; nothing executes
    amount = meal.price;
  }
  const reason = `Office order ${order.id}: ${type} requested on ticket ${ticket.id}${amount ? `, ${amount} minor units` : ""}`;
  const res = await act(store, "teamchat_request_approval",
    { channel: OFFICE_CHANNEL, subject: ticket.id, amount, reason }, ["approval", ticket.id, type]);
  const id = res?.approval_id ?? res?.id ?? res?.approval?.id ?? res?.approval?.approval_id ?? res?.request_id;
  if (!id) throw new Outage("approval request returned no approval id");
  store.putPending(String(id), ticket.id, order.id, type, amount, ctx.payload);
  return { summary: `Requested approval ${id} in ${OFFICE_CHANNEL} for ${type} on office order ${order.id} (amount ${amount} minor units); nothing executed until approved (BR-6, FR-10, SEC-3, AC-8).` };
}

const decisionOf = (a) => String(a?.status ?? a?.approval?.status ?? a?.decision ?? "").toLowerCase();

export async function handleApprovalDecided(store, { payload, virtual_now }) {
  const id = payload?.approval_id;
  if (typeof id !== "string" || !id) return { status: "rejected", summary: "approval.decided needs payload.approval_id (FR-11)." };
  const p = store.getPending(id);
  if (!p) return { status: "handled", summary: `Approval ${id} is not one this desk requested; ignored, nothing changed (FR-11, WF-4).` };
  if (p.status !== "pending" && p.status !== "approved") {
    return { status: "handled", summary: `Approval ${id} was already ${p.status}; duplicate decision changes nothing (FR-11, WF-4, AC-18).` };
  }
  let verified = decisionOf(await worldCall("teamchat_get_approval", { approval_id: id }));
  if (verified === "granted") verified = "approved";
  if (verified === "denied" || verified === "declined") verified = "rejected";
  if (!verified) verified = String(payload?.decision ?? "").toLowerCase();
  if (verified === "pending") return { status: "deferred", summary: `Approval ${id} is still pending; nothing executed (FR-11, WF-4).` };
  if (verified !== "approved" && verified !== "rejected") throw new Outage(`approval ${id} status not confirmed`);

  const ticket = await getTicket(p.ticket_id);
  if (verified === "rejected") {
    await replyAndSet(store, ticket, "approval-rejected",
      "Thanks for your request. It wasn't approved, so we haven't made any change or payment. A member of our team will be in touch if anything more is needed.",
      "open", { status: ticket.status });
    store.setPendingStatus(id, "rejected");
    const summary = `Approval ${id} rejected: no ${p.type} performed on office order ${p.order_id}; customer informed and left for staff (FR-11, BR-6, WF-4, AC-8).`;
    store.putTicket(ticket.id, "rejected", summary, "done");
    return { status: "handled", summary };
  }
  store.setPendingStatus(id, "approved");
  const order = normOrder(await worldCall("orders_get", { order_id: p.order_id }), p.order_id);
  const ctx = buildCtx(store, ticket, order, p.type, virtual_now, JSON.parse(p.payload ?? "{}"));
  // The workflow re-checks cutoff, remaining amount and allergens against virtual_now (FR-11).
  const res = await runHandler(store, ctx);
  store.setPendingStatus(id, "executed");
  return { status: res.status, summary: `Approved ${id}; ${res.summary} (FR-11, BR-6, WF-4)`.slice(0, 2000) };
}

export async function handleRefundSettled(store, { payload }) {
  const id = payload?.refund_id;
  if (typeof id !== "string" || !id) return { status: "rejected", summary: "refund.settled needs payload.refund_id (FR-12)." };
  const first = store.settleRefund(id, payload.order_id, payload.amount);
  return { status: "handled", summary: first
    ? `Refund ${id} marked settled; no customer message (FR-12, S-2).`
    : `Refund ${id} was already settled; duplicate changes nothing (FR-12, AC-18).` };
}
