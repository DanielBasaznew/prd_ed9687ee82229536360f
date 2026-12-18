import { worldCall, act } from "./gateway.js";

export const SIGNATURE = "The Larkspur Pantry team";
export const ESCALATION_CHANNEL = "#support-escalations";

const unwrap = (r, key) => (r && typeof r === "object" && r[key] && typeof r[key] === "object" ? r[key] : r) ?? {};

export function normTicket(raw, id) {
  const t = unwrap(raw, "ticket");
  const attachments = [t.photo, t.photo_url, ...(t.photos ?? []), ...(t.attachments ?? []), ...(t.images ?? [])].filter(Boolean);
  return {
    id: String(t.id ?? t.ticket_id ?? id),
    customer: t.customer ?? t.customer_id ?? null,
    orderId: t.order_id ?? t.order ?? null,
    status: t.status ?? null,
    text: [t.subject, t.text ?? t.message ?? t.body].filter(Boolean).join(". "),
    mergedInto: t.merged_into ?? t.merged_into_ticket_id ?? null,
    createdAt: t.created_at ?? t.created ?? null,
    hasPhoto: attachments.length > 0 || t.has_photo === true,
    raw: t,
  };
}

export function normOrder(raw, id) {
  const o = unwrap(raw, "order");
  return {
    id: String(o.id ?? o.order_id ?? id),
    customer: o.customer ?? o.customer_id ?? null,
    total: Number.isInteger(o.total) ? o.total : null,
    finalSale: o.final_sale === true,
    giftCard: o.gift_card === true,
    subscriptionId: o.subscription_id ?? o.subscription ?? null,
    raw: o,
  };
}

export async function getTicket(id) {
  return normTicket(await worldCall("helpdesk_get_ticket", { ticket_id: id }), id);
}

export async function searchIds(query) {
  const r = await worldCall("helpdesk_search", { query });
  let list = Array.isArray(r) ? r : (r?.ticket_ids ?? r?.ids ?? r?.tickets ?? r?.results ?? []);
  if (!Array.isArray(list)) list = [];
  return list.map((x) => String(typeof x === "object" && x ? (x.id ?? x.ticket_id) : x));
}

/** Short, warm, signed reply followed by a status change (skipped when the status is already set). */
export function composeReply(body) {
  return `Hello,\n\n${body.trim()}\n\nWarm regards,\n${SIGNATURE}`;
}

export async function replyAndSet(store, ticket, tag, body, status, state) {
  await act(store, "helpdesk_reply", { ticket_id: ticket.id, text: composeReply(body) }, ["reply", ticket.id, tag]);
  await setStatus(store, ticket, status, state);
}

export async function setStatus(store, ticket, status, state = {}) {
  const current = state.status ?? ticket.status;
  if (current === status) return;
  await act(store, "helpdesk_set_status", { ticket_id: ticket.id, status }, ["status", ticket.id, status]);
  state.status = status;
}

/** Hands a ticket to staff: teamchat_post, no business action, ticket left open/pending. */
export async function escalate(store, ticket, reason, rules) {
  const text = `Needs a human: ticket ${ticket.id}${ticket.orderId ? `, order ${ticket.orderId}` : ""}. Reason: ${reason} (${rules.join(", ")}). No automatic action was taken.`;
  await act(store, "teamchat_post", { channel: ESCALATION_CHANNEL, text }, ["escalate", ticket.id]);
  if (ticket.status !== "open" && ticket.status !== "pending") await setStatus(store, ticket, "open");
}
