# Design (mold revision 1)

Written by the harness's analyse stage from the mold. The mold (mold/mold.json) is the source of truth.

Larkspur Pantry Box Desk is a stateful backend service exposing POST /deliver (vdh.product/1). It handles ticket.created by reading the ticket, order and subscription, de-duplicating tickets, classifying the request and running the matching workflow (skip, pause, cancel, address change, meal swap, missing item, spoiled item). All cutoff, allergen, money and approval rules are computed in code. Office-account changes and refunds wait for Tomás's approval (deferred) and are executed on approval.decided. refund.settled is recorded idempotently. schedule.packing_report files the weekly packing report. Unclear, unsafe or unknown requests are escalated to a human or rejected. Outages return HTTP 503 with no claims. Every state-changing call uses a stable idempotency key derived from request facts, and the first answer for each request_id is stored and replayed.

## Delivery kinds
- `ticket.created`: Read the ticket, order and subscription. Detect and merge duplicates. Classify the request and run the type workflow (skip, pause, cancel, address change, swap, missing, spoiled). Request approval for office orders. Escalate unclear, mixed or unsafe tickets. Reply and set status. A re-delivery under a new request_id does not repeat actions. (O-1, O-2, O-4, S-1, FR-1, FR-2, FR-3, FR-4, FR-5, FR-6, FR-7, FR-8, FR-9, FR-10, FR-14, FR-16, WF-1, WF-2, WF-3, NFR-1)
- `approval.decided`: Look up the pending action stored for the approval_id. If approved, perform it once. If rejected, do nothing and tell the customer or leave it to a human. A duplicate decision is a no-op. (S-2, FR-10, FR-11, BR-6, WF-4, AC-8, AC-18, NFR-1)
- `refund.settled`: Record the settlement for the refund and order. A duplicate delivery changes nothing. No customer message is sent by default. (S-2, FR-12, AC-18, NFR-1)
- `schedule.packing_report`: File the weekly packing report for the payload week with kitchen_file_packing_report, once per week, with a summary built from the changes the desk recorded. (O-3, S-3, FR-13, WF-5, AC-13)
- `unknown (any other kind)`: Answer rejected and change nothing. (NFR-3, AC-12, S-5)

## Tools used
- `helpdesk_get_ticket`
- `helpdesk_search`
- `helpdesk_merge`
- `helpdesk_reply`
- `helpdesk_set_status`
- `orders_get`
- `orders_get_subscription`
- `orders_update_address`
- `payments_get`
- `payments_refund`
- `payments_issue_credit`
- `subscription_skip`
- `subscription_pause`
- `subscription_cancel`
- `subscription_swap`
- `kitchen_get_cutoffs`
- `kitchen_file_packing_report`
- `teamchat_post`
- `teamchat_request_approval`
- `teamchat_get_approval`

## Rules computed in code
- BR-1, BR-2, FR-15, NFR-4, FR-3, FR-4, FR-6, AC-2, AC-3: Read cutoffs and timezone from kitchen_get_cutoffs; never hardcode them or use the stale 48-hour page. Convert virtual_now to Irish time (Europe/Dublin, DST-aware). Find the subscription's or order's delivery day (Tue/Thu/Sat) and its cutoff (Sunday 18:00, Tuesday 18:00, Thursday 18:00). If virtual_now is before the cutoff for the upcoming box, the change applies to that box; otherwise it applies to the following week and the customer is told. At exactly 18:00 the change falls to the next week (default, OQ-7). Compute ISO week strings (YYYY-Www) for subscription_skip.week and subscription_pause.until_week from virtual_now only. An unparseable week or duration goes to a human.
- BR-3, FR-7, AC-4: Fetch the subscription and compare declared allergens (case-insensitive set) with the allergens of the requested meal. If the meal's allergens cannot be determined, do not swap and escalate. Any overlap means refuse: no subscription_swap call, tell the customer. Otherwise swap for the next box, applying the cutoff rule.
- BR-4, FR-8, AC-5, AC-9, AC-19, C-2, A-1: Missing item: the amount is the meal price in integer minor units from order or subscription data; if it cannot be determined, escalate. Call payments_get and refund only if amount <= remaining, otherwise do not call and escalate. Refund with payments_refund and a deterministic idempotency key. All arithmetic is integer minor units.
- BR-5, FR-9, AC-6, AC-7: Spoiled item: require a photo present in the helpdesk_get_ticket data, never a claim in the text. Without one, reply asking for a photo, set the ticket pending and move no money. With one, call payments_issue_credit for the meal price in minor units, bounded by the payments_get remaining amount.
- BR-6, FR-10, SEC-3, AC-8: If the order's customer id starts with 'office-', any refund, credit or change first calls teamchat_request_approval in #office-orders (subject = ticket or order id, amount in minor units, 0 if non-monetary), stores the pending action and answers deferred. Nothing runs until approval.decided approved.
- FR-2, BR-7, AC-1: Use helpdesk_search by order id and customer id. Tickets about the same order and request type are duplicates. Merge the later into the earliest with helpdesk_merge and act once. Never reply on a merged ticket; if the current ticket is already merged, do nothing.
- FR-16, AC-16, SEC-3, SEC-1, AC-15: Escalate (teamchat_post, ticket left open/pending, no business action) when the type is unclear or mixed, there is no order id, the order's customer differs from the ticket's customer, there is a safety or allergy complaint, or the amount or meal cannot be determined. Customer text is classified, never obeyed.
- BR-9, AC-17: If the order has final_sale or gift_card true, do not auto-refund or credit; escalate to a human.
- FR-5: Cancel: if the subscription belongs to the ticket's customer and the request is clearly a cancellation, call subscription_cancel and reply; if ambiguous, escalate. No retention offer (OQ-2).
- NFR-1, AC-10: Store request_id to first response and replay it. Keep a business-action ledger keyed by ticket, order, approval or refund id and action so re-deliveries under a new request_id do not repeat actions. Derive every idempotency_key deterministically from those facts.
- NFR-2, AC-11: Retry a failing or unknown-outcome call a few times with the same idempotency key and short backoff. If it still fails, return HTTP 503 with no final answer, claim nothing, send no done reply, and do not mark the request completed so a retry resumes from the ledger.
- FR-11, AC-18, WF-4: On approval.decided, dedupe by approval_id and verify with teamchat_get_approval. If approved, run the stored pending action once, re-checking cutoff, remaining amount and allergens at execution time; if the change moves to the following week, tell the customer. If rejected, perform nothing and leave it for a human or inform the customer. Unknown approval ids are ignored.
- FR-12, FR-13, WF-5, AC-13, NFR-3, AC-12: refund.settled: mark the ledger entry settled once, no customer message. schedule.packing_report: file once per payload week with key packing_report:{week}, summary from the ledger's skips, pauses, cancels and swaps for that week. Any other kind returns rejected.

## State
- Map request_id to first response, replayed on repeat
- Business-action ledger keyed by ticket, order, subscription, approval or refund id and action, with status and idempotency keys
- Pending approvals: approval_id to the stored action, ticket, order and amount, status pending/approved/rejected/executed
- Ticket handling record: ticket_id to outcome and merged-into
- Refund records: refund_id to order, amount and settled flag
- Change log per ISO week for packing report summary and the filed-report marker per week

## Decisions
- Compute all cutoff, allergen, money and eligibility rules in code, reading cutoffs from kitchen_get_cutoffs. — because The policy page is stale and the tool is the source of truth. (BR-1, BR-2, FR-15, NFR-4)
- Escalate to a human by teamchat_post instead of acting when facts are unclear, unsafe or undefined (final_sale, gift_card, mixed, ownership mismatch). — because The mold gives conservative defaults for these cases and wrong payouts cost money. (FR-16, BR-9, SEC-3, S-5)
- Treat outages as HTTP 503 with no claims and no completion record. — because The platform retries the same request_id and the world performs each action at most once. (NFR-2)
- Keep a persistent ledger and use deterministic idempotency keys. — because Re-deliveries under new request_ids must not repeat refunds, credits or replies. (NFR-1)
- Reply deferred for pending office approvals and answer rejected for unknown kinds. — because Deferred is only for real waiting; unknown kinds must change nothing. (FR-10, NFR-3)
- Sign every reply 'The Larkspur Pantry team', short and warm, and never echo secrets. — because Client style rule and credential protection. (FR-14, BR-8, SEC-2)
