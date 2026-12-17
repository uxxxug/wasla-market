# ADR-079: الاستضافةُ المحلّيّةُ لـMarket — حزمةُ Compose للخدماتِ النشطةِ وحدَها، بحارسٍ وبرهانٍ آليّ

**Status:** Accepted (engineering). Deployment is **not** authorised by this ADR.
**Date:** 2026-12-17
**Decider:** مالكُ البرنامج — «WASLA MASTER ENGINEERING TAKEOVER DIRECTIVE» (2026-12-16) §11 وقرارُه في 2026-12-17: الاستضافةُ على خادمٍ محلّيٍّ مملوك، وRender خارجَ الخطّة.
**Related:** [ADR-073](./ADR-073-render-test-environment-only.md) · [ADR-076](./ADR-076-integration-through-wasla-core-ownership-freeze.md) · [ADR-077](./ADR-077-store-order-fulfillment-through-wasla-core.md) · [ADR-040](./ADR-040-backup-restore-policy.md) · [`LOCAL_HOSTING.md`](../08-infrastructure/LOCAL_HOSTING.md) · CLM-0791 · M6-18B

## Context

- No Compose file, edge, or owned-server backup existed in the repository; every deploy path targeted Render.
- Under ADR-076, 11 of the 16 service packages are frozen (owned by CORE / MOVE). Their image migrations exit 78 by design.

## Decision

- **D1 — Scope is the ownership register.** `infra/local/compose.yaml` runs only packages whose status is `active` or `partially-frozen` *and* that can start in production: marketplace, search, delivery. `customers` sits behind the `core-identity` profile (it refuses production until CORE identity verification is wired, ADR-076). `partners` is migrated but not run (no start script).
- **D2 — One image, by digest.** The Market image comes only from `WASLA_MARKET_IMAGE` (no default). PostgreSQL and Caddy are pinned by `@sha256`.
- **D3 — Least privilege in the database.** Services and migrations use `wasla_app` (no SUPERUSER / CREATEDB / CREATEROLE / REPLICATION / BYPASSRLS). The admin role is for init and backup only. Extensions are created by the admin at init.
- **D4 — One published port.** Only the edge publishes 80/443. Everything else is on an `internal: true` network.
- **D5 — Backup is proven by restore.** `backup.sh` (pg_dump -Fc + sha256) and `restore-drill.sh` (sha256 first, restore into `--network none`, content fingerprint compared).
- **D6 — Guard and proof.** `scripts/checks/validate-local-stack.sh` with `scripts/checks/validate-local-stack.py` (9 mutation cases) enforces D2–D4 and the edge ↔ `infra/render/app-rewrites.json` mapping on the resolved Compose config. `scripts/local/stack-smoke.sh` in `.github/workflows/local-stack.yml` boots the stack and measures 22 claims.

## Not decided here (owner)

Server specification, DNS and real TLS certificate, off-site backup provider/location/retention, whether `local-stack` becomes a required check, and production cutover.

## Consequences

- The label READY FOR LOCAL DEPLOYMENT stays unavailable until the stack runs on the owner's server.
- Open gaps G1–G6 are listed in `LOCAL_HOSTING.md` §5.
