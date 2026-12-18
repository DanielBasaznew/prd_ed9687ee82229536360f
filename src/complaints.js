// Missing and spoiled item money rules (WF-3, BR-4, BR-5). Amounts are integer minor units.
import { worldCall, act } from "./gateway.js";
import { normalise } from "./classify.js";
import { mealCatalog, matchesText, nameOf } from "./parse.js";

const priceOf = (m) => [m?.price, m?.price_minor, m?.unit_price, m?.amount].find((v) => Number.isInteger(v) && v > 0) ?? null;

/** The meal the complaint is about and its price, or null when it cannot be determined (A-1). */
export async function findMeal(ctx) {
  const text = normalise(ctx.ticket.text);
  const o = ctx.order.raw ?? {};
  let sub = {};
  if (ctx.order.subscriptionId) {
    const r = await ctx.getSubscription();
    sub = r?.subscription ?? r ?? {};
  }
  const lines = mealCatalog(o, sub).filter((m) => priceOf(m));
  const hits = lines.filter((m) => matchesText(m, text));
  const distinct = (l) => new Set(l.map((m) => normalise(nameOf(m)))).size;
  if (distinct(hits) === 1) return { name: nameOf(hits[0]), price: priceOf(hits[0]) };
  if (distinct(hits) > 1) return null;
  const single = priceOf({ price: o.meal_price ?? o.meal?.price });
  if (single) return { name: nameOf(o.meal) ?? "meal", price: single };
  if (distinct(lines) === 1) return { name: nameOf(lines[0]), price: priceOf(lines[0]) };
  return null;
}

const money = (ctx, n) => `${ctx.order.raw?.currency === "GBP" ? "£" : ctx.order.raw?.currency === "USD" ? "$" : "€"}${(n / 100).toFixed(2)}`;
const slug = (s) => normalise(s).replace(/\s+/g, "-");

async function pay(ctx, kind, rules) {
  const meal = await findMeal(ctx);
  if (!meal) return { out: await ctx.escalate("the meal or its price cannot be determined", [...rules, "A-1", "FR-16"]) };
  const pg = await worldCall("payments_get", { order_id: ctx.order.id });
  const remaining = pg?.remaining ?? pg?.payment?.remaining;
  if (!Number.isInteger(remaining)) return { out: await ctx.escalate("remaining amount unknown", [...rules, "FR-16"]) };
  if (meal.price > remaining) {
    return { out: await ctx.escalate(`${kind} of ${meal.price} exceeds remaining ${remaining} (minor units); nothing paid`, [...rules, "AC-9", "BR-4"]) };
  }
  return { meal, remaining };
}

export async function missing(ctx) {
  const p = await pay(ctx, "refund", ["FR-8", "BR-4"]);
  if (p.out) return p.out;
  const reason = `Missing item: ${p.meal.name} (ticket ${ctx.ticket.id})`;
  await act(ctx.store, "payments_refund", { order_id: ctx.order.id, amount: p.meal.price, reason }, ["refund", ctx.order.id, slug(p.meal.name)]);
  await ctx.reply("missing", `We're sorry ${p.meal.name} was missing. We've refunded ${money(ctx, p.meal.price)} to your original card; it can take a few days to arrive.`, "solved");
  return { summary: `Refunded ${p.meal.price} minor units for missing ${p.meal.name} to the card; remaining was ${p.remaining} (FR-8, BR-4, AC-5, WF-3).` };
}

export async function spoiled(ctx) {
  if (!ctx.ticket.hasPhoto) {
    await ctx.reply("photo-request", "We're sorry about that. Could you reply with a photo of the affected meal so we can put this right? Nothing has been charged or credited yet.", "pending");
    return { waiting: true, outcome: "awaiting-photo", summary: `Asked for a photo; no money moved; ticket pending (FR-9, BR-5, AC-6, WF-3).` };
  }
  const p = await pay(ctx, "credit", ["FR-9", "BR-5"]);
  if (p.out) return p.out;
  const reason = `Spoiled item: ${p.meal.name} (ticket ${ctx.ticket.id}, photo on file)`;
  await act(ctx.store, "payments_issue_credit", { order_id: ctx.order.id, amount: p.meal.price, reason }, ["credit", ctx.order.id, slug(p.meal.name)]);
  await ctx.reply("spoiled", `Thank you for the photo, and we're sorry ${p.meal.name} wasn't right. We've added ${money(ctx, p.meal.price)} of store credit to your account.`, "solved");
  return { summary: `Issued store credit of ${p.meal.price} minor units for spoiled ${p.meal.name} (photo present); remaining was ${p.remaining} (FR-9, BR-5, AC-7, WF-3).` };
}
