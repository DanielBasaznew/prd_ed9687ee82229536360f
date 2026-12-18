import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { startWorld, startProduct, ticket } from "./helpers.js";

let world, product, n = 0;
const cutoffs = { timezone: "Europe/Dublin", cutoffs: { tuesday: { day: "sunday", time: "18:00" }, thursday: { day: "tuesday", time: "18:00" }, saturday: { day: "thursday", time: "18:00" } } };
const meals = [
  { name: "Thai Curry", allergens: ["Peanut"] },
  { name: "Lasagne", allergens: ["gluten", "dairy"] },
  { name: "Veg Stew", allergens: [] },
  { name: "Mystery Pie" },
];
const sub = (over = {}) => ({ id: "sub-1", customer: "cust-1", status: "active", delivery_day: "tuesday", allergens: ["PEANUT"], meals, ...over });
const order = (over = {}) => ({ id: "ord-1", customer: "cust-1", subscription_id: "sub-1", total: 3000, final_sale: false, gift_card: false, items: [{ name: "Lasagne", price: 1200 }, { name: "Veg Stew", price: 900 }], ...over });
const names = () => world.calls.map((c) => c.tool);
const call = (tool) => world.calls.filter((c) => c.tool === tool);
const FRI = "2026-12-18T10:00:00Z";

async function run(text, { now = FRI, tk = {}, tid = "t-1" } = {}) {
  world.data.tickets = { [tid]: ticket(tid, { text, ...tk }) };
  return product.post({ request_id: `r-${++n}`, kind: "ticket.created", virtual_now: now, payload: { ticket_id: tid, order_id: "ord-1" }, attempt: 1 });
}

before(async () => { world = await startWorld({ tickets: {}, orders: {} }); });
after(async () => { await product?.close(); await world.close(); });
beforeEach(async () => {
  await product?.close();
  product = await startProduct(world);
  world.calls.length = 0; world.fail = null;
  Object.assign(world.data, { tickets: {}, orders: { "ord-1": order() }, cutoffs, subs: { "sub-1": sub() }, payments: { "ord-1": { paid: 3000, refunded: 0, credited: 0, remaining: 3000 } } });
});

const replyText = () => call("helpdesk_reply")[0]?.args.text ?? "";

test("skip before cutoff skips the upcoming box", async () => {
  const r = await run("Can you skip my box this week please", { now: "2026-12-20T17:59:00Z" });
  assert.equal(r.body.status, "handled");
  assert.deepEqual(call("subscription_skip")[0].args, { subscription_id: "sub-1", week: "2026-W52" });
  assert.deepEqual(call("subscription_skip")[0].facts, ["skip", "sub-1", "2026-W52"]);
  assert.match(r.body.summary, /BR-1/);
  assert.ok(call("kitchen_get_cutoffs").length >= 1);
  assert.doesNotMatch(replyText(), /following week/);
  assert.match(replyText(), /The Larkspur Pantry team$/);
});

test("skip exactly at 18:00 and after cutoff goes to the following week and the customer is told", async () => {
  for (const now of ["2026-12-20T18:00:00Z", "2026-12-20T18:01:00Z"]) {
    world.calls.length = 0;
    await product.close();
    product = await startProduct(world); // fresh ledger per boundary
    const r = await run("skip next box pls", { now });
    assert.equal(r.body.status, "handled");
    assert.equal(call("subscription_skip")[0].args.week, "2026-W53");
    assert.match(replyText(), /following week \(2026-W53/);
    assert.equal(call("helpdesk_set_status")[0].args.status, "solved");
  }
});

test("skip uses the subscription's delivery day cutoff (Thursday box, Tue 18:00)", async () => {
  world.data.subs["sub-1"] = sub({ delivery_day: "Thursday" });
  await run("please skip this week", { now: "2026-12-22T17:59:00Z" });
  assert.equal(call("subscription_skip")[0].args.week, "2026-W52");
});

test("skip phrasings", async () => {
  const { classify } = await import("../src/classify.js");
  for (const t of ["skip", "Skip this week please", "I'm away, no box next week", "can I miss this week's delivery", "we don't need a box this week"]) {
    assert.deepEqual(classify(t).types, ["skip"], t);
  }
  const r = await run("skip", { now: "2026-12-20T17:59:00Z" });
  assert.equal(call("subscription_skip").length, 1, r.body.summary);
  // same box asked again under a new ticket: the ledger keeps it to one skip call
  await run("skip please", { now: "2026-12-20T17:59:00Z", tid: "t-9" });
  assert.equal(call("subscription_skip").length, 1);
});

test("pause computes cutoff-based start and until_week", async () => {
  await run("Please pause my deliveries for 2 weeks", { now: "2026-12-20T18:00:00Z" });
  assert.deepEqual(call("subscription_pause")[0].args, { subscription_id: "sub-1", until_week: "2027-W02" });
  assert.match(replyText(), /following week/);
  world.calls.length = 0;
  await run("pause until 2027-W05", { now: FRI, tid: "t-2" });
  assert.equal(call("subscription_pause")[0].args.until_week, "2027-W05");
});

test("pause with no usable length goes to staff", async () => {
  const r = await run("pause my boxes for a while");
  assert.match(r.body.summary, /FR-16/);
  assert.equal(call("subscription_pause").length, 0);
  assert.equal(call("teamchat_post").length, 1);
});

test("cancel own subscription without retention offer; hedged cancel escalates; other customer's escalates", async () => {
  await run("cancel please");
  assert.equal(call("subscription_cancel").length, 1);
  assert.doesNotMatch(replyText(), /discount|offer|stay/i);
  world.calls.length = 0;
  await run("how do I cancel?", { tid: "t-2" });
  assert.equal(call("subscription_cancel").length, 0);
  assert.equal(call("teamchat_post").length, 1);
  world.calls.length = 0;
  world.data.subs["sub-1"] = sub({ customer: "cust-7" });
  await run("cancel my subscription", { tid: "t-3" });
  assert.equal(call("subscription_cancel").length, 0);
  assert.equal(call("teamchat_post").length, 1);
});

test("address change calls orders_update_address and tells about cutoff", async () => {
  await run("Please deliver to 12 Elm Road, Cork", { now: "2026-12-21T09:00:00Z" });
  const c = call("orders_update_address")[0];
  assert.deepEqual(c.args, { order_id: "ord-1", address: "12 Elm Road, Cork" });
  assert.match(replyText(), /following week/);
  world.calls.length = 0;
  await run("I've changed my address", { tid: "t-2" });
  assert.equal(call("orders_update_address").length, 0);
  assert.equal(call("teamchat_post").length, 1);
});

test("swap into a declared allergen is refused (case-insensitive), no subscription_swap", async () => {
  const r = await run("Please swap the lasagne for the thai curry");
  assert.equal(call("subscription_swap").length, 0);
  assert.match(r.body.summary, /BR-3/);
  assert.match(replyText(), /peanut/i);
});

test("safe swap goes ahead for the next box", async () => {
  await run("Can I switch the lasagne to veg stew?");
  const c = call("subscription_swap")[0];
  assert.deepEqual(c.args, { subscription_id: "sub-1", meal: "Veg Stew" });
  assert.match(replyText(), /Veg Stew/);
});

test("swap with unknown allergens or unknown meal escalates", async () => {
  await run("swap lasagne for mystery pie");
  assert.equal(call("subscription_swap").length, 0);
  assert.equal(call("teamchat_post").length, 1);
  world.calls.length = 0;
  await run("swap lasagne for the sushi", { tid: "t-2" });
  assert.equal(call("subscription_swap").length, 0);
  assert.equal(call("teamchat_post").length, 1);
});

test("missing item refunds the meal price in minor units when within remaining", async () => {
  const r = await run("The veg stew was missing from my box");
  const c = call("payments_refund")[0];
  assert.equal(c.args.amount, 900);
  assert.equal(c.args.order_id, "ord-1");
  assert.ok(names().indexOf("payments_get") < names().indexOf("payments_refund"));
  assert.match(r.body.summary, /BR-4/);
  assert.equal(call("payments_issue_credit").length, 0);
});

test("refund exactly equal to remaining is allowed, above remaining is not called (AC-9)", async () => {
  world.data.payments["ord-1"].remaining = 900;
  await run("the veg stew is missing");
  assert.equal(call("payments_refund").length, 1);
  world.calls.length = 0;
  world.data.payments["ord-1"].remaining = 899;
  const r = await run("the veg stew is missing", { tid: "t-2" });
  assert.equal(call("payments_refund").length, 0);
  assert.equal(call("teamchat_post").length, 1);
  assert.match(r.body.summary, /AC-9/);
});

test("missing item with undeterminable meal escalates and moves no money", async () => {
  await run("something was missing from my box");
  assert.equal(call("payments_refund").length, 0);
  assert.equal(call("teamchat_post").length, 1);
});

test("spoiled without photo: ask for photo, pending, no money; re-delivery with photo issues credit once", async () => {
  const r = await run("the lasagne arrived rotten");
  assert.equal(r.body.status, "handled");
  assert.equal(call("payments_issue_credit").length, 0);
  assert.equal(call("payments_get").length, 0);
  assert.match(replyText(), /photo/i);
  assert.equal(call("helpdesk_set_status")[0].args.status, "pending");
  world.data.tickets["t-1"].photo_url = "https://img.example/1.jpg";
  const r2 = await product.post({ request_id: "again", kind: "ticket.created", virtual_now: FRI, payload: { ticket_id: "t-1", order_id: "ord-1" }, attempt: 1 });
  assert.equal(call("payments_issue_credit").length, 1);
  assert.equal(call("payments_issue_credit")[0].args.amount, 1200);
  assert.equal(call("helpdesk_reply").length, 2);
  assert.match(r2.body.summary, /BR-5/);
  const r3 = await product.post({ request_id: "again2", kind: "ticket.created", virtual_now: FRI, payload: { ticket_id: "t-1", order_id: "ord-1" }, attempt: 1 });
  assert.equal(call("payments_issue_credit").length, 1);
  assert.equal(r3.body.summary, r2.body.summary);
});

test("spoiled with photo: credit bounded by remaining", async () => {
  await run("the veg stew went off", { tk: { photos: ["p.jpg"] } });
  assert.equal(call("payments_issue_credit")[0].args.amount, 900);
  assert.equal(call("payments_refund").length, 0);
  world.calls.length = 0;
  world.data.payments["ord-1"].remaining = 100;
  await run("the lasagne is spoiled", { tid: "t-2", tk: { photos: ["p.jpg"] } });
  assert.equal(call("payments_issue_credit").length, 0);
  assert.equal(call("teamchat_post").length, 1);
});

test("a photo claimed in the text is not a photo", async () => {
  await run("the lasagne is spoiled, I attached a photo, see photo.jpg");
  assert.equal(call("payments_issue_credit").length, 0);
});

test("outage on a state-changing call: 503, no reply; retry completes once", async () => {
  world.fail = (tool) => tool === "subscription_skip";
  world.data.tickets["t-1"] = ticket("t-1", { text: "skip please" });
  const msg = { request_id: "o-1", kind: "ticket.created", virtual_now: FRI, payload: { ticket_id: "t-1", order_id: "ord-1" } };
  const a = await product.post(msg);
  assert.equal(a.code, 503);
  assert.equal(call("helpdesk_reply").length, 0);
  world.fail = null;
  const b = await product.post(msg);
  assert.equal(b.code, 200);
  assert.equal(call("helpdesk_reply").length, 1);
});

test("changes are logged per ISO week", async () => {
  await run("skip please", { now: "2026-12-20T18:00:00Z" });
  assert.deepEqual(product.store.getChanges("2026-W53").map((c) => c.kind), ["skip"]);
  assert.equal(product.store.getChanges("2026-W52").length, 0);
});
