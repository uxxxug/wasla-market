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
