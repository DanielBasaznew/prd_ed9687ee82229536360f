# #2 Change and complaint workflows: cutoffs, skip/pause/cancel/address/swap, missing and spoiled item money rules

- State: closed (by the commit with the trailer "Issue: #2" that changes this line)
- Order: larkspur-order-1
- Run: 01a28a0b-2647-72df-92b9-e4e46e2322e9
- Remote: https://github.com/DanielBasaznew/prd_ed9687ee82229536360f/issues/2
- Requirements: O-2, FR-3, FR-4, FR-5, FR-6, FR-7, FR-8, FR-9, FR-15, BR-1, BR-2, BR-3, BR-4, BR-5, WF-2, WF-3
- Acceptance criteria: AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-9
- Opened: 2026-12-18T16:49:46.373Z

Implement type workflows on top of the foundation. Cutoffs: read kitchen_get_cutoffs (cutoffs and timezone; never hardcode, never use the stale 48-hour page); convert virtual_now to Europe/Dublin (DST-aware); Tue boxes close Sun 18:00, Thu boxes close Tue 18:00, Sat boxes close Thu 18:00; a change after the cutoff applies to the following week and the customer is told; exactly 18:00 falls to next week (default). Compute ISO week strings from virtual_now. Skip -> subscription_skip(week); pause -> subscription_pause(until_week) with cutoff-based start; cancel -> subscription_cancel when clearly a cancellation for the customer's own subscription (no retention offer), else escalate; address change -> orders_update_address respecting cutoff. Meal swap -> compare declared subscription allergens (case-insensitive) with the new meal's allergens; refuse and tell the customer on any overlap or escalate if allergens cannot be determined; otherwise subscription_swap for next box. Missing item -> payments_get, refund meal price (integer minor units) via payments_refund only if <= remaining, else do not call and escalate. Spoiled item -> require a photo in ticket data; without it ask for a photo, set pending, move no money; with it payments_issue_credit for meal price bounded by remaining. Record changes in a per-ISO-week change log. Tests for every boundary and rule.
