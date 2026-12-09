DROP INDEX IF EXISTS "ix_stores_core_owner";
ALTER TABLE "stores" DROP COLUMN IF EXISTS "core_owner_identity_id";
