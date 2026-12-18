# #1 Service foundation: /deliver contract, idempotency ledger, world client, ticket intake, duplicates, escalation, replies and outage handling

- State: closed (by the commit with the trailer "Issue: #1" that changes this line)
- Order: larkspur-order-1
- Run: 01a28a0b-2647-72df-92b9-e4e46e2322e9
- Remote: https://github.com/DanielBasaznew/prd_ed9687ee82229536360f/issues/1
- Requirements: O-1, O-4, S-1, S-2, S-5, FR-1, FR-2, FR-14, FR-16, NFR-1, NFR-2, NFR-3, NFR-4, BR-7, BR-8, BR-9, BR-10, SEC-1, SEC-2, SEC-3, C-1, C-2, WF-1
- Acceptance criteria: AC-1, AC-10, AC-11, AC-12, AC-14, AC-15, AC-16, AC-17, AC-19
- Opened: 2026-12-18T16:49:46.373Z

Build the HTTP server (POST /deliver on 127.0.0.1, vdh.product/1 request/delivery contract, no auth). Implement: request_id -> first response store and replay; persistent business-action ledger with deterministic idempotency keys derived from ticket/order/approval/refund ids so re-deliveries under new request_ids do not repeat actions; tool client for the world (practice copy during build, live with app token in acceptance; never echo or log the token); retry a few times with the same key then return HTTP 503 with no 'done' reply and no completion record; unknown delivery kinds answered rejected with no changes.

ticket.created intake: helpdesk_get_ticket (ids only in payload), orders_get, orders_get_subscription where relevant; skip if the ticket is already merged/handled; helpdesk_search by order and customer id to detect duplicates, merge later into earliest with helpdesk_merge and act once, never reply on a merged ticket; verify the order belongs to the ticket's customer; classify the request treating customer text strictly as data (ignore injection attempts); escalate via teamchat_post and leave ticket open/pending with no business action when unclear/mixed/contradictory, no order id, ownership mismatch, safety/allergy complaint, or final_sale/gift_card orders; unknown request types are not acted on. Replies via helpdesk_reply are short, warm, signed 'The Larkspur Pantry team', followed by helpdesk_set_status. Amounts always integer minor units. Use virtual_now as the only clock. Include tests for the contract, replay, re-delivery, 503, rejected kinds, duplicate merge, escalation, prompt-injection and reply format.
