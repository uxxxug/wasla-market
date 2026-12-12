# ADR-078: تعديلُ التقييمِ وسحبُه — نافذةٌ قابلةٌ للضبط، ثمّ مسارٌ إداريٌّ، وسجلُّ تدقيقٍ كامل

**Status:** Accepted (engineering). Two values await the owner (see Open decisions).
**Date:** 2026-12-12
**Decider:** مالكُ البرنامج — «WASLA — MASTER COMPLETION EXECUTION DIRECTIVE» (2026-12-12)، بندُ التقييمات: «السماح بالتعديل أو السحب خلال مدة محددة. بعد انقضاء المدة، يلزم مسار مراجعة إدارية. ابنِ سجل تدقيق كاملًا. لا تخترع مدة زمنية؛ اجعلها إعدادًا قابلًا للضبط، وارفع القيمة الافتراضية المقترحة للمالك.»
**Related:** [ADR-014](./ADR-014-reputation-derived-scores-and-fact-sourced-fraud-signals.md) · [`REPUTATION_HTTP.md`](../04-api/REPUTATION_HTTP.md) · [`REPUTATION_PERSISTENCE.md`](../02-architecture/REPUTATION_PERSISTENCE.md) · [`REPUTATION_FRAUD.md`](../03-domain/REPUTATION_FRAUD.md)
**Amends:** ADR-014 §5 (a rating was immutable once submitted). It does not change the score model or ruleset v1.

## Context

- Under ADR-014 a rating was written once and never changed. The owner now requires that the rater can amend or retract within a bounded period, an administrative path after it, and a complete audit.
- The ledger is append-only (ADR-014 D2): no fact is updated or deleted. A retraction therefore cannot delete the `rating_received` fact.
- Ruleset v1 weighs `rating_received` flatly (2 points, whatever the stars), so stars do not move the score.

## Decision

- **D1 — Self-service window is configuration, with no default in code.** `REPUTATION_RATING_REVISION_WINDOW_HOURS` (whole hours, 1..8760; the upper bound is a typo guard, not policy), measured from the rating's `submitted_at`. Absent ⇒ self-service is refused with `REPUTATION_RATING_REVISION_DISABLED` (422). Present but malformed ⇒ the service refuses to start. After the window ⇒ `REPUTATION_RATING_REVISION_WINDOW_CLOSED` (422, `details.revision_window_hours`).
- **D2 — Routes.**
  - `POST /reputation/ratings/{ratingId}/amend` and `/retract` (scope `reputation:rating:write`, `ownerScoped`). The token beneficiary must be the rater; anyone else gets `REPUTATION_RATING_NOT_FOUND` (404, ADR-009).
  - `POST /reputation/ratings/{ratingId}/admin-revisions` (new scope `reputation:rating:moderate`, `ownerScoped`). The bound identity is the administrator, recorded as `actor_reference`. It requires `admin_reason_code` from a locked list: `rater_request_after_window`, `policy_violation`, `abusive_rating`, `data_correction`. It works at any time, including when no window is configured.
  - `GET /reputation/ratings/{ratingId}/revisions` (`reputation:rating:read`, internal): the audit trail, oldest first.
- **D3 — Optimistic concurrency.** Every revision carries `expected_revision`. The write is one conditional `UPDATE … WHERE id = $1 AND revision = $expected`; the loser of a race gets `REPUTATION_RATING_REVISION_STALE` (409, `details.current_revision`). `ux_reputation_rating_revisions_sequence (rating_id, revision)` is the second line of defence.
- **D4 — A retraction is final and compensating, not destructive.**
  - The rating row stays with `status = 'retracted'`.
  - A `rating_retracted` fact is appended with `source_event_id` = the rating id.
  - `computeScore` drops both that fact and the matching `rating_received` (`withoutVoidedRatings`), so the score equals the score the ledger would give without the rating. There is no invented negative weight.
  - A `rating_retracted` fact cannot be written through `POST /reputation/facts`.
  - A retracted rating cannot be revised again (`REPUTATION_RATING_RETRACTED`, 409).
- **D5 — An amendment changes no score** under ruleset v1: it updates the rating's stars and reason, and writes the audit row and event. An amendment that changes nothing is refused (400).
- **D6 — Audit.**
  - `reputation_rating_revisions` is append-only. Each row records revision n, action, actor (`rater`/`admin`), `actor_reference`, `admin_reason_code`, the before and after stars and reason, `voiding_fact_id`, and the time.
  - CHECK constraints tie the shape together: admin ⇔ reason code, and retracted ⇔ voiding fact.
  - Every revision emits one `reputation.rating_revised` v1 event through the outbox, in the same transaction as the rating, the audit row, and (on retraction) the fact and score.
- **D7 — Fraud rules observe behaviour, not the voided effect.** `rating_extremity_burst` keeps counting a retracted rating, at the stars it was retracted with. Retracting a burst of extreme ratings must not erase the pattern.
- **D8 — Idempotency.** The write routes require `Idempotency-Key` (scope `revise_rating`). The same key with the same payload replays the stored response, and nothing is written twice. The same key with a different payload gets `REPUTATION_IDEMPOTENCY_KEY_REUSED`.

## Consequences

- Migration `drizzle/0003_rating_revisions` adds four columns to `reputation_ratings` (with defaults, so existing rows become `active` revision 1) and one new table. The `.down.sql` refuses to run once a revision or a `rating_retracted` fact exists, because dropping them would silently resurrect retracted ratings in the score.
- The rating wire shape gains `status`, `revision`, `revised_at`, and `retracted_at`. These are additive.
- Ten tables, 20 enforced constraints, and 12 indexes; the drift guards were updated to these numbers.

## Open decisions (owner)

1. **Self-service window value.** There is no default in code. Options:
   - (a) 24 h: short, close to the moment of service, and fewer late disputes.
   - (b) 72 h: matches ruleset v1's `rating_window_hours`, so the rater has the same span to rate and to revise.
   - (c) 168 h (7 days): most lenient, with more chance of a score moving after decisions were taken on it.
   - Engineering suggestion: (b), for one consistent span. Until the owner sets a value, only administrators can revise.
2. **Administrative reason-code list.** Confirm, extend, or rename the four codes. Changing the list is a contract change (`events.json`, OpenAPI, the CHECK constraint, and a migration).
3. **Who may hold `reputation:rating:moderate`.** Which administrative roles in the admin console receive the scope.
