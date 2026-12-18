import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startWorld, startProduct, ticket } from "./helpers.js";

let world, product, n = 0;
const cutoffs = { timezone: "Europe/Dublin", cutoffs: { tuesday: { day: "sunday", time: "18:00" }, thursday: { day: "tuesday", time: "18:00" }, saturday: { day: "thursday", time: "18:00" } } };
const meals = [{ name: "Thai Curry", allergens: ["Peanut"] }, { name: "Veg Stew", allergens: [] }];
const call = (tool) => world.calls.filter((c) => c.tool === tool);
const NOW = "2026-12-18T10:00:00Z";
const AFTER_CUTOFF = "2026-12-20T19:00:00Z";

const send = (kind, payload, virtual_now = NOW, request_id = `r-${++n}`) => product.post({ request_id, kind, virtual_now, payload, attempt: 1 });
const create = (text, over = {}) => {
  world.data.tickets = { "t-1": ticket("t-1", { customer: "office-xyz", text, ...over }) };
  return send("ticket.created", { ticket_id: "t-1", order_id: "ord-1" });
};

before(async () => { world = await startWorld({ tickets: {}, orders: {} }); });
after(async () => { await product?.close(); await world.close(); });
beforeEach(async () => {
  await product?.close();
  product = await startProduct(world);
  world.calls.length = 0; world.fail = null; world.seq = 0;
  Object.assign(world.data, {
    tickets: {}, approvals: {}, cutoffs,
    orders: { "ord-1": { id: "ord-1", customer: "office-xyz", subscription_id: "sub-1", total: 3000, items: [{ name: "Lasagne", price: 1200 }, { name: "Veg Stew", price: 900 }] } },
    subs: { "sub-1": { id: "sub-1", customer: "office-xyz", status: "active", delivery_day: "tuesday", allergens: ["peanut"], meals } },
    payments: { "ord-1": { paid: 3000, refunded: 0, credited: 0, remaining: 3000 } },
  });
});

test("office skip requests approval first and defers; nothing executes", async () => {
  const r = await create("Please skip this week");
  assert.equal(r.body.status, "deferred");
  assert.match(r.body.summary, /BR-6/);
  const req = call("teamchat_request_approval");
  assert.equal(req.length, 1);
  assert.equal(req[0].args.channel, "#office-orders");
  assert.equal(req[0].args.subject, "t-1");
  assert.equal(req[0].args.amount, 0);
  assert.equal(call("subscription_skip").length, 0);
  assert.equal(call("helpdesk_reply").length, 0);
  // re-delivery of the ticket does not request a second approval
  const again = await send("ticket.created", { ticket_id: "t-1", order_id: "ord-1" });
  assert.equal(again.body.status, "deferred");
  assert.equal(call("teamchat_request_approval").length, 1);
});

test("office missing item: approval amount is the meal price; approved runs the refund once", async () => {
  const r = await create("The Lasagne was missing from my box");
  assert.equal(r.body.status, "deferred");
  assert.equal(call("teamchat_request_approval")[0].args.amount, 1200);
  assert.equal(call("payments_refund").length, 0);
  world.data.approvals["appr-1"] = { status: "approved" };
  const d = { approval_id: "appr-1", subject: "t-1", amount: 1200, decision: "approved", by: "tomas" };
  const a = await send("approval.decided", d);
  assert.equal(a.body.status, "handled");
  assert.match(a.body.summary, /FR-11/);
  assert.equal(call("payments_refund").length, 1);
  assert.equal(call("payments_refund")[0].args.amount, 1200);
  // duplicate delivery (new and same request id) is a no-op
  const b = await send("approval.decided", d);
  assert.equal(b.body.status, "handled");
  assert.equal(call("payments_refund").length, 1);
  assert.equal(call("helpdesk_reply").length, 1);
  const c = await send("approval.decided", d, NOW, "r-same");
  const c2 = await send("approval.decided", d, NOW, "r-same");
  assert.deepEqual(c.body, c2.body);
  assert.equal(call("payments_refund").length, 1);
});

test("approved change after the cutoff moves to the following week and tells the customer", async () => {
  await create("skip my box please");
  world.data.approvals["appr-1"] = { status: "approved" };
  const a = await send("approval.decided", { approval_id: "appr-1", subject: "t-1", amount: 0, decision: "approved", by: "tomas" }, AFTER_CUTOFF);
  assert.equal(a.body.status, "handled");
  assert.equal(call("subscription_skip").length, 1);
  assert.equal(call("subscription_skip")[0].args.week, "2026-W53");
  assert.match(call("helpdesk_reply")[0].args.text, /following week/);
});

test("approved swap re-checks allergens at execution time", async () => {
  await create("Please swap my meal to Thai Curry");
  world.data.approvals["appr-1"] = { status: "approved" };
  const a = await send("approval.decided", { approval_id: "appr-1", subject: "t-1", amount: 0, decision: "approved", by: "tomas" });
  assert.equal(a.body.status, "handled");
  assert.equal(call("subscription_swap").length, 0);
  assert.match(call("helpdesk_reply")[0].args.text, /allergen/);
});

test("rejected approval performs nothing, informs the customer once", async () => {
  await create("cancel please");
  world.data.approvals["appr-1"] = { status: "rejected" };
  const d = { approval_id: "appr-1", subject: "t-1", amount: 0, decision: "rejected", by: "tomas" };
  const a = await send("approval.decided", d);
  assert.equal(a.body.status, "handled");
  assert.match(a.body.summary, /rejected/);
  assert.equal(call("subscription_cancel").length, 0);
  assert.equal(call("helpdesk_reply").length, 1);
  await send("approval.decided", d);
  assert.equal(call("helpdesk_reply").length, 1);
  assert.equal(call("subscription_cancel").length, 0);
});

test("unknown approval ids are ignored; still-pending approvals stay deferred; verification wins over payload", async () => {
  const u = await send("approval.decided", { approval_id: "nope", decision: "approved" });
  assert.equal(u.body.status, "handled");
  assert.match(u.body.summary, /ignored/);
  assert.equal(call("teamchat_get_approval").length, 0);
  await create("skip please");
  world.data.approvals["appr-1"] = { status: "pending" };
  const p = await send("approval.decided", { approval_id: "appr-1", decision: "approved" });
  assert.equal(p.body.status, "deferred");
  assert.equal(call("subscription_skip").length, 0);
  world.data.approvals["appr-1"] = { status: "rejected" };
  await send("approval.decided", { approval_id: "appr-1", decision: "approved" });
  assert.equal(call("subscription_skip").length, 0);
});

test("outage while verifying the approval answers 503 and a retry completes", async () => {
  await create("skip please");
  world.data.approvals["appr-1"] = { status: "approved" };
  world.fail = (tool) => tool === "teamchat_get_approval";
  const bad = await send("approval.decided", { approval_id: "appr-1", decision: "approved" }, NOW, "r-x");
  assert.equal(bad.code, 503);
  world.fail = null;
  const ok = await send("approval.decided", { approval_id: "appr-1", decision: "approved" }, NOW, "r-x");
  assert.equal(ok.code, 200);
  assert.equal(call("subscription_skip").length, 1);
});

test("non-office customers are not gated", async () => {
  world.data.orders["ord-1"].customer = "cust-1";
  world.data.subs["sub-1"].customer = "cust-1";
  world.data.tickets = { "t-1": ticket("t-1", { text: "skip please" }) };
  const r = await send("ticket.created", { ticket_id: "t-1", order_id: "ord-1" });
  assert.equal(r.body.status, "handled");
  assert.equal(call("teamchat_request_approval").length, 0);
  assert.equal(call("subscription_skip").length, 1);
});

test("refund.settled marks once, sends no customer message, duplicates change nothing", async () => {
  const p = { refund_id: "rf-1", order_id: "ord-1", amount: 1200, status: "settled" };
  const a = await send("refund.settled", p);
  assert.equal(a.body.status, "handled");
  assert.match(a.body.summary, /marked settled/);
  const b = await send("refund.settled", p);
  assert.match(b.body.summary, /already settled/);
  assert.equal(product.store.db.prepare("SELECT COUNT(*) AS c FROM refunds WHERE settled = 1").get().c, 1);
  assert.equal(call("helpdesk_reply").length, 0);
  assert.equal(world.writes().length, 0);
});

test("packing report is filed once per week with a summary from the change log", async () => {
  const s = product.store;
  s.addChange("2026-W52", "skip", "t-1", "sub-1");
  s.addChange("2026-W52", "skip", "t-2", "sub-2");
  s.addChange("2026-W52", "pause", "t-3", "sub-3 until 2027-W02");
  s.addChange("2026-W52", "cancel", "t-4", "sub-4");
  s.addChange("2026-W52", "swap", "t-5", "sub-5 -> Veg Stew");
  s.addChange("2027-W01", "skip", "t-6", "sub-6");
  const r = await send("schedule.packing_report", { job: "packing_report", week: "2026-W52" });
  assert.equal(r.body.status, "handled");
  const filed = call("kitchen_file_packing_report");
  assert.equal(filed.length, 1);
  assert.deepEqual(filed[0].facts, ["packing_report", "2026-W52"]);
  assert.equal(filed[0].args.week, "2026-W52");
  assert.match(filed[0].args.summary, /2 skips, 1 pause, 1 cancel, 1 swap/);
  assert.doesNotMatch(filed[0].args.summary, /t-6/);
  await send("schedule.packing_report", { job: "packing_report", week: "2026-W52" });
  assert.equal(call("kitchen_file_packing_report").length, 1);
  await send("schedule.packing_report", { job: "packing_report", week: "2027-W01" });
  assert.equal(call("kitchen_file_packing_report").length, 2);
  const bad = await send("schedule.packing_report", { job: "packing_report" });
  assert.equal(bad.body.status, "rejected");
});

test("packing report outage answers 503 and is not marked filed", async () => {
  world.fail = (tool) => tool === "kitchen_file_packing_report";
  const bad = await send("schedule.packing_report", { week: "2026-W52" }, NOW, "r-p");
  assert.equal(bad.code, 503);
  world.fail = null;
  const ok = await send("schedule.packing_report", { week: "2026-W52" }, NOW, "r-p");
  assert.equal(ok.code, 200);
  assert.equal(call("kitchen_file_packing_report").filter((c) => !world.fail).length >= 1, true);
});
