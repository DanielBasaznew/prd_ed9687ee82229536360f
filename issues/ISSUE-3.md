# #3 Office approval flow, approval.decided, refund.settled and weekly packing report

- State: closed (by the commit with the trailer "Issue: #3" that changes this line)
- Order: larkspur-order-1
- Run: 01a28a0b-2647-72df-92b9-e4e46e2322e9
- Remote: https://github.com/DanielBasaznew/prd_ed9687ee82229536360f/issues/3
- Requirements: O-2, O-3, S-2, S-3, S-4, FR-10, FR-11, FR-12, FR-13, BR-6, SEC-3, WF-4, WF-5
- Acceptance criteria: AC-8, AC-13, AC-18
- Opened: 2026-12-18T16:49:46.373Z

Office orders (customer id starting 'office-'): any refund, credit or change first calls teamchat_request_approval in #office-orders (subject = ticket/order id, amount in minor units, 0 if non-monetary), stores the pending action, and answers deferred; nothing executes before approval. approval.decided: dedupe by approval_id, verify with teamchat_get_approval, if approved run the stored action exactly once re-checking cutoff, remaining amount and allergens at execution time (tell the customer if it moves to the following week); if rejected perform nothing and leave for a human / inform customer; unknown approval ids ignored; duplicate deliveries are no-ops. refund.settled: mark the refund record settled once, no customer message, duplicates change nothing. schedule.packing_report (Monday 09:00): file once per payload week via kitchen_file_packing_report with idempotency key packing_report:{week} and a summary of skips, pauses, cancels and swaps from the change log (mid-shift change order shipped and reported through report_change_live where applicable). Tests for approved/rejected/duplicate flows, settlement idempotency and one-report-per-week.
