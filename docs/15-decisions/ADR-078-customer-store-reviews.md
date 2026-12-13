# ADR-078: تقييماتُ العملاءِ للمتاجر — مدّةُ تعديلٍ قابلةٌ للضبط، ثمّ مسارٌ إداريّ، وسجلُّ تدقيقٍ كامل

**Status:** Accepted (engineering). Three items await the owner (see Open decisions). · **Amendment 1 (2026-12-13, CLM-0764):** open decision 1 is resolved by the owner (72 h); four gaps found in audit are recorded below — read the amendment before the open decisions.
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

## Amendment 1 — 2026-12-13 (CLM-0764, market audit)

Added after the fact; the text above is unchanged as the record of what was decided on 2026-12-12.

**Source:** owner directive «WASLA — MASTER ENGINEERING DIRECTIVE» §4.2 (ratings): a rating only after a completed, verified transaction; edit or withdraw within **72 h**; 72 h is an approved value and must stay centrally configurable; after the window, changes go through a documented administrative review; Market and Move Pro ratings are not mixed.

### A1 — Open decision 1 is resolved: 72 h

- The value is **72**. It stays configuration (`MARKETPLACE_REVIEW_REVISION_WINDOW_HOURS`), not a code default: D2 is unchanged and the parser still has no fallback, so an environment that does not set it keeps self-service disabled rather than silently picking a value.
- `packages/config/env-registry.json` gains `"example": "72"` (default stays `null`), so the generated `.env.example` — the template for local and test environments — carries `72`. The `core-e2e` suite passes `"72"` through the same parser (CLM-0763, PR #58 — open, not merged at the time of writing).
- **Not done here, on purpose:** no production or Render value is set. Market's Render workspace is frozen (directive §4.6; `infra/render/deploy-target.json` `mode: frozen`); setting it there is an owner step. `infra/environments/*/environment.json` hold environment facts, not runtime variables, so there is no non-production manifest in this repository that carries runtime values.

### A2 — Gap against §4.2: no verified-transaction requirement (was open decision 3)

§4.2 requires a completed, verified transaction before a rating. The code does not: any customer with a verified beneficiary may review any `approved` store once (`services/marketplace/src/app/customer-reviews.ts`, submit path checks store status and self-review only). Open decision 3 is therefore answered by the directive, and the code is **behind** the decision. Closing it needs a delivered-order check against `services/delivery` (or the order record CORE holds) and a new error code — a contract change, its own PR with tests. Until then the feature is not reachable in production anyway (A3).

### A3 — No role holds any `marketplace:customer-review:*` scope (open decision 2, part)

`packages/authz-policy/src/grants.ts` `PRODUCTION_GRANTS` gives no role `marketplace:customer-review:read`, `:write` or `:moderate`; only delivery and search hold marketplace scopes. No app or bot calls these routes (C-07a not built). So in the production composition the routes are unreachable, and **no one** holds `moderate`. Who holds it (a support/ops admin role, not the store owner) remains the owner's decision; granting it is a policy change with its own tests.

### A4 — Retract-then-resubmit restarts the window

D5 lets a customer submit a new review after retracting. The new review has its own `submitted_at`, so its 72 h window starts again. A reviewer can therefore keep changing their rating of a store indefinitely by retracting and resubmitting every 72 h, which defeats the purpose of a closed window. Two options for the owner: (a) the window is per (store, reviewer) from the first-ever submission, or (b) a resubmission after retraction counts as a change and is refused after the original window. No code change until decided.

### A5 — The reviewer is caller-asserted

The review routes use the `tenantScoped` binding (beneficiary `required`: the calling service names the `obo` beneficiary) rather than `asserted` (a user assertion signed for that beneficiary). With the service-auth key holders limited to Market's own services this is the existing trust model, but for a rating that feeds CORE reputation, binding the reviewer to a user assertion is stronger. Recorded as an engineering follow-up, not changed here.

### A6 — Document conflict with the CLM-0759 branch

Branch `reputation/rating-amend-retract` (head `f2b161e6`, PR #55 closed unmerged 2026-12-12) carries its own `docs/15-decisions/ADR-078-rating-amendment-and-retraction.md`. That file **is not** this ADR: the number collided before CLM-0760 took it. This file is the only ADR-078 on `main`; the branch's file is a historical artefact of the superseded attempt and must not be merged (see `docs/16-progress/BRANCH_EVIDENCE.md`).
