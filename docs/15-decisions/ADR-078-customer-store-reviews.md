# ADR-078: تقييماتُ العملاءِ للمتاجر — مدّةُ تعديلٍ قابلةٌ للضبط، ثمّ مسارٌ إداريّ، وسجلُّ تدقيقٍ كامل

**Status:** Accepted (engineering). Three items await the owner (see Open decisions).
**Date:** 2026-12-12
**Decider:** مالكُ البرنامج — «WASLA — MASTER COMPLETION EXECUTION DIRECTIVE» (2026-12-12)، بندُ التقييمات: «السماح بالتعديل أو السحب خلال مدة محددة. بعد انقضاء المدة، يلزم مسار مراجعة إدارية. ابنِ سجل تدقيق كاملًا. لا تخترع مدة زمنية؛ اجعلها إعدادًا قابلًا للضبط، وارفع القيمة الافتراضية المقترحة للمالك.»
**Related:** [ADR-076](./ADR-076-integration-through-wasla-core-ownership-freeze.md) (CORE owns reputation; `services/reputation` is frozen) · [Runbook](../14-runbooks/MARKETPLACE_REVIEW_SIGNAL_RELAY.md) · CLM-0760 · M5-16

## Context

- Under ADR-076, MARKET may not extend `services/reputation`; CORE owns scores and publishes `market.review.rated` / `market.review.retracted` v1 as the inputs MARKET sends.
- A first attempt (CLM-0759, branch `reputation/rating-amend-retract`) built the feature inside the frozen service. It was not merged and is kept as a reference only (`BRANCH_EVIDENCE.md`).
- MARKET had no place where a customer reviews a store. The review itself (stars, text, who wrote it) is MARKET data; the score derived from it is CORE's.

## Decision

- **D1 — Storage in `services/marketplace`.** Migration `0005_customer_reviews` adds three tables:
  - `customer_reviews` — one row per review; `status` `active|retracted`, `revision`, `submitted_at`, `revised_at`, `retracted_at`. A partial unique index allows one *active* review per (store, reviewer).
  - `customer_review_revisions` — append-only audit: revision n, action, actor type (`reviewer|admin`), actor public id, admin reason code, previous and new stars and text, time. CHECK constraints tie admin ⇔ reason code.
  - `customer_review_core_signals` — the outbox to CORE (see D6).
- **D2 — Self-service window is configuration, with no default in code.** `MARKETPLACE_REVIEW_REVISION_WINDOW_HOURS` (whole hours 1..8760; the bound is a typo guard, not policy), measured from the **first** submission so that amending never extends it. Absent ⇒ `CUSTOMER_REVIEW_REVISION_DISABLED` (422). Malformed ⇒ the service refuses to start. After the window ⇒ `CUSTOMER_REVIEW_REVISION_WINDOW_CLOSED` (422, `details.window_hours`, `details.window_closed_at`).
- **D3 — Routes** (scopes `marketplace:customer-review:read|write|moderate`):
  - `GET /stores/{storeSlug}/customer-reviews` — paged, newest first, `status` filter.
  - `POST /stores/{storeSlug}/customer-reviews` — the reviewer is the token's `obo` beneficiary, never a body field. The store must be `approved`; its owner and active staff get `CUSTOMER_REVIEW_SELF_REVIEW` (422).
  - `POST …/{reviewId}/amend` and `/retract` — the reviewer only; anyone else gets `CUSTOMER_REVIEW_NOT_FOUND` (404, no existence leak).
  - `POST …/{reviewId}/admin-revisions` — `moderate` scope; the `obo` beneficiary is recorded as the administrator. Requires `reason_code` from a locked list: `reviewer_request_after_window`, `policy_violation`, `abusive_content`, `data_correction`. Works at any time, including with no window configured.
  - `GET …/{reviewId}/revisions` — `moderate` scope; the audit trail.
- **D4 — Optimistic concurrency.** Every revision carries `expected_revision`; the write is one conditional update, and the loser of a race gets `CUSTOMER_REVIEW_REVISION_STALE` (409, `details.current_revision`). A unique (review, revision) index is the second line of defence.
- **D5 — Retraction is final and non-destructive.** The row stays with `status = retracted`; further changes get `CUSTOMER_REVIEW_RETRACTED` (409). The customer may then submit a new review.
- **D6 — Signals to CORE.** A signal is written in the same transaction only when both `WASLA_CORE_ORGANIZATION_ID` is set and the store has `core_owner_identity_id`. Submit ⇒ `rated` for `review_id:1`; amend ⇒ `retracted` for the old reference, then `rated` for the new one; retract ⇒ `retracted`. Review text never leaves MARKET. A one-shot relay (`review-relay` script) sends them with the published builders, keeps per-review order, retries transient failures with capped exponential backoff, and dead-letters permanent rejections. Scheduling is the server's job.
- **D7 — Idempotency.** All four writes require `Idempotency-Key`; the fingerprint covers store, review, actor and input.

## Consequences

- `SERVICE_ROUTES` 176→182; `ENFORCED_OPERATIONS` 172→178; `ENFORCED_SCOPES` 137→140; `TOKEN_BOUND_OPERATION_COUNT` 45→49; seven new error codes (32 in total).
- Thirteen marketplace tables. The `.down.sql` drops the three tables and is the only destructive step; it is not run in production without an owner decision.
- Not built yet: customer and admin screens that call these routes (C-07a), and a live run against a production CORE.

## Open decisions (owner)

1. **Self-service window value.** Options:
   - (a) 24 h — short, close to the purchase, fewer late disputes.
   - (b) 72 h — the same span used elsewhere for ratings. Engineering suggestion, for one consistent span.
   - (c) 168 h — most lenient; more scores move after decisions were taken on them.
   Until set, only administrators can revise.
2. **Reason-code list** and **who holds `marketplace:customer-review:moderate`.** Changing the list is a contract change (OpenAPI, CHECK constraint, migration).
3. **Verified purchase.** Whether a review requires a delivered order from that store. Today any verified customer may review an approved store once.

## Amendment CLM-0765 (2026-12-13) — verified purchase, 72 h default, no window reopening

Directive §5.2 (owner, 2026-12-13) settles Open decisions 1 and 3. Named by claim, not by number, because PR #59 (CLM-0764, not merged) carries its own "Amendment 1".

- **A — Verified purchase (Open decision 3).** `POST /stores/{storeSlug}/customer-reviews` requires `order_public_id`. MARKET trusts nothing from the client: it reads the order from `services/delivery` (`GET /store-orders/{id}`, signed **on behalf of the reviewer** (`obo`) with the incoming ADR-060 user assertion forwarded as-is, scope `delivery:store-order:read`, new `PRODUCTION_GRANTS[marketplace]` role — **owner approval required**, security-policy change) and requires: owner = the `obo` beneficiary; store = the reviewed store, compared by the server-held slug from both services (delivery hides `store_id` from its responses by design; the slug is unique and immutable); `fulfillment_state = delivered` and `payment_state = captured`. Missing / another customer's / another store's order ⇒ one answer, `CUSTOMER_REVIEW_PURCHASE_NOT_FOUND` (422, no existence leak). Refund states (`refunding`, `partially_refunded`, `refunded`) ⇒ `CUSTOMER_REVIEW_PURCHASE_REFUNDED`. Anything else ⇒ `CUSTOMER_REVIEW_PURCHASE_NOT_COMPLETED`. Delivery down, unexpected answer, or `DELIVERY_SERVICE_URL` absent ⇒ `503`, never acceptance. Owner and active staff stay `CUSTOMER_REVIEW_SELF_REVIEW` even with a completed order in their own name. One active review per order (`ux_customer_reviews_active_order`).
- **B — Default 72 h (Open decision 1).** `MARKETPLACE_REVIEW_REVISION_WINDOW_HOURS` defaults to `72` in code (`CUSTOMER_REVIEW_REVISION_WINDOW_HOURS_DEFAULT`), `env-registry.json` and `.env.example`. Set-but-blank or malformed ⇒ the service refuses to start (fail closed). `CUSTOMER_REVIEW_REVISION_DISABLED` is kept in the contract but no longer reachable from the server's configuration.
- **C — Withdraw + resubmit does not reopen the window.** Migration `0006_customer_review_verified_purchase` adds `revision_window_started_at` (backfilled from `submitted_at`, then `NOT NULL`) and `order_public_id`. A new review inherits the earliest window start of any earlier review by the same reviewer on the same store; resubmitting after that window ⇒ `CUSTOMER_REVIEW_REVISION_WINDOW_CLOSED`; amend/retract are measured from the inherited start. After the window only the administrative path remains (unchanged).
- **Enforce-mode prerequisite (owner / platform config).** Delivery's read route is `beneficiary: "asserted"` (customer only, ADR-060 D2). With delivery in `enforce`, the forwarded assertion must list `delivery` in its `aud` (channel-edge route audience for `POST /stores/{slug}/customer-reviews`); `via` is `marketplace`, so no `forwarders` entry is needed. Until that is configured, delivery answers 401 and MARKET answers `503` — fail closed, no review is written. Not verified against a real delivery.
- **Not decided here (owner):** whether a partial refund should still allow a review (today: refused); whether delivery should expose `store_id` to services (would allow id comparison instead of slug); who holds `marketplace:customer-review:moderate` (still no production role).
- Error codes 32→35. Tests: `customer-review.test.ts` 32 · `customer-reviews.integration.test.ts` 24 · whole marketplace integration suite 207 passed / 2 skipped (real-CORE file) on local PostgreSQL 18.

