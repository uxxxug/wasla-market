-- D-STORE-IDENTITY (owner decision, 2026-12-09): a store is a Market entity
-- owned by a CORE identity. The column is a reference, never a copy: CORE owns
-- the identity; Market keeps the commercial store. Nullable so existing stores
-- stay valid while they are linked; linkage is verified against CORE before it
-- is written.
-- Backfill-safe: nullable, so existing rows keep their meaning (no owner linked).
-- @wasla-upgrade-proof: all-non-baseline

ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "core_owner_identity_id" UUID;
CREATE INDEX IF NOT EXISTS "ix_stores_core_owner" ON "stores" ("core_owner_identity_id");
