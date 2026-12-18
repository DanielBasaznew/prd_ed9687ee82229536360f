// Change workflows: skip, pause, cancel, address change, meal swap (WF-2). Cutoffs come from kitchen_get_cutoffs.
import { worldCall, act } from "./gateway.js";
import { parseCutoffs, targetBox, dayIndex, isoWeek, localParts } from "./cutoffs.js";
import { parsePauseLength, pauseUntil, parseAddress, allergenSet, mealCatalog, swapTarget, nameOf } from "./parse.js";
import { normalise } from "./classify.js";

const unwrapSub = (r) => (r?.subscription && typeof r.subscription === "object" ? r.subscription : r) ?? {};

/** Loads the customer's own subscription and the box a change made now would reach. */
async function setup(ctx, rules) {
  const { order, ticket } = ctx;
  if (!order.subscriptionId) return { out: await ctx.escalate("the order has no subscription", ["FR-16", ...rules]) };
  const sub = unwrapSub(await ctx.getSubscription());
  if (sub.customer !== ticket.customer && sub.customer_id !== ticket.customer) {
    return { out: await ctx.escalate("the subscription does not belong to the ticket's customer", ["FR-16", "SEC-3"]) };
  }
  const boxDay = dayIndex(sub.delivery_day ?? sub.deliveryDay ?? sub.day);
  const cutoffs = parseCutoffs(await worldCall("kitchen_get_cutoffs", {}));
  const box = boxDay >= 0 ? targetBox(ctx.virtual_now, cutoffs, boxDay) : null;
  if (!box) return { out: await ctx.escalate("delivery day or cutoff cannot be determined", ["FR-15", "BR-1", "FR-16"]) };
  const note = box.movedToNextWeek
    ? `The packing cutoff for this week's box has passed, so this applies to the following week (${box.week}, delivery ${box.deliveryDate}).`
    : `This applies to your box for ${box.week} (delivery ${box.deliveryDate}).`;
  return { sub, box, note, id: order.subscriptionId };
}

const done = (ctx, kind, box, text) => ({ summary: `${text} Week ${box.week}${box.movedToNextWeek ? " (after cutoff, following week)" : ""} (BR-1, ${kind}, WF-2).` });

export async function skip(ctx) {
  const s = await setup(ctx, ["BR-1", "FR-3"]);
  if (s.out) return s.out;
  await act(ctx.store, "subscription_skip", { subscription_id: s.id, week: s.box.week }, ["skip", s.id, s.box.week]);
  ctx.store.addChange(s.box.week, "skip", ctx.ticket.id, s.id);
  await ctx.reply("skip", `Your box is skipped. ${s.note}`, "solved");
  return done(ctx, "FR-3", s.box, `Skipped ${s.id}.`);
}

export async function pause(ctx) {
  const s = await setup(ctx, ["BR-1", "FR-4"]);
  if (s.out) return s.out;
  const until = pauseUntil(parsePauseLength(ctx.ticket.text), s.box.week);
  if (!until) return ctx.escalate("pause length or end week unclear", ["FR-4", "FR-16"]);
  await act(ctx.store, "subscription_pause", { subscription_id: s.id, until_week: until }, ["pause", s.id, s.box.week, until]);
  ctx.store.addChange(s.box.week, "pause", ctx.ticket.id, `${s.id} until ${until}`);
  await ctx.reply("pause", `Your subscription is paused from ${s.box.week} until ${until}, when boxes resume. ${s.note}`, "solved");
  return done(ctx, "FR-4", s.box, `Paused ${s.id} until ${until}.`);
}

const HEDGE = /\b(thinking (about|of)|considering|might|maybe|not sure|should i|how (do|can|would|could)|what happens|if i cancel|can i cancel|is it possible)\b/;

export async function cancel(ctx) {
  const { order, ticket } = ctx;
  if (!order.subscriptionId) return ctx.escalate("cancellation without a subscription on the order", ["FR-5", "FR-16"]);
  const sub = unwrapSub(await ctx.getSubscription());
  if (sub.customer !== ticket.customer && sub.customer_id !== ticket.customer) return ctx.escalate("the subscription is not the ticket customer's", ["FR-5", "SEC-3"]);
  if (HEDGE.test(normalise(ticket.text)) || /\?/.test(ticket.text) && !/\bplease\b/i.test(ticket.text)) {
    return ctx.escalate("cancellation is not clearly requested", ["FR-5", "FR-16"]);
  }
  if (/cancel/i.test(String(sub.status ?? ""))) return ctx.escalate("the subscription is already cancelled", ["FR-5", "FR-16"]);
  await act(ctx.store, "subscription_cancel", { subscription_id: order.subscriptionId }, ["cancel", order.subscriptionId]);
  const now = localParts(ctx.virtual_now, "Europe/Dublin");
  const week = isoWeek(Date.UTC(now.y, now.m - 1, now.d));
  ctx.store.addChange(week, "cancel", ticket.id, order.subscriptionId);
  await ctx.reply("cancel", "Your subscription is cancelled. We're sorry to see you go and you'd be welcome back anytime.", "solved");
  return { summary: `Cancelled ${order.subscriptionId} for the ticket's own customer (FR-5, WF-2).` };
}

export async function address(ctx) {
  const s = await setup(ctx, ["BR-1", "FR-6"]);
  if (s.out) return s.out;
  const addr = parseAddress(ctx.ticket);
  if (!addr) return ctx.escalate("new address not clearly given", ["FR-6", "FR-16"]);
  await act(ctx.store, "orders_update_address", { order_id: ctx.order.id, address: addr }, ["address", ctx.order.id, addr]);
  ctx.store.addChange(s.box.week, "address", ctx.ticket.id, ctx.order.id);
  await ctx.reply("address", `Your delivery address is updated to ${addr}. ${s.note}`, "solved");
  return done(ctx, "FR-6", s.box, `Address updated on ${ctx.order.id}.`);
}

/** True when the requested swap would clearly hit a declared allergen (a refusal changes nothing, so needs no approval). */
export async function swapWouldConflict(ctx) {
  try {
    if (!ctx.order.subscriptionId) return false;
    const sub = unwrapSub(await ctx.getSubscription());
    if (sub.customer !== ctx.ticket.customer && sub.customer_id !== ctx.ticket.customer) return false;
    const meal = swapTarget(ctx.ticket.text, mealCatalog(sub, ctx.order.raw));
    if (!meal || meal === "ambiguous") return false;
    const declared = allergenSet(sub.allergens);
    const ma = allergenSet(meal.allergens ?? meal.contains ?? meal.allergen ?? meal.allergen_list);
    return !!declared && !!ma && [...ma].some((a) => declared.has(a));
  } catch { return false; }
}

export async function swap(ctx) {
  const s = await setup(ctx, ["BR-3", "FR-7"]);
  if (s.out) return s.out;
  const meal = swapTarget(ctx.ticket.text, mealCatalog(s.sub, ctx.order.raw));
  if (!meal || meal === "ambiguous") return ctx.escalate("the requested meal cannot be identified", ["FR-7", "FR-16"]);
  const declared = allergenSet(s.sub.allergens);
  const mealAllergens = allergenSet(meal.allergens ?? meal.contains ?? meal.allergen ?? meal.allergen_list);
  if (!declared || !mealAllergens) return ctx.escalate("allergens cannot be determined for the swap", ["BR-3", "FR-7", "FR-16"]);
  const clash = [...(mealAllergens ?? [])].filter((a) => declared.has(a));
  const name = nameOf(meal);
  if (clash.length) {
    await ctx.reply("swap-refused", `We can't swap to ${name} because it contains ${clash.join(", ")}, which your subscription lists as an allergen. Your box stays as it is, and we're happy to help you pick another meal.`, "solved");
    return { summary: `Refused swap to ${name}: declared allergen overlap (${clash.join(", ")}); no subscription_swap call (BR-3, FR-7, AC-4).` };
  }
  await act(ctx.store, "subscription_swap", { subscription_id: s.id, meal: name }, ["swap", s.id, s.box.week, normalise(name)]);
  ctx.store.addChange(s.box.week, "swap", ctx.ticket.id, `${s.id} -> ${name}`);
  await ctx.reply("swap", `We've swapped your meal to ${name}. ${s.note}`, "solved");
  return done(ctx, "FR-7", s.box, `Swapped ${s.id} to ${name}; no allergen overlap (BR-3).`);
}
