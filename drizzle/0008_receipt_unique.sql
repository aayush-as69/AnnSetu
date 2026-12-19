-- Older receipts used six characters of the allocation id, so two could collide. Give any
-- duplicate (beyond the first) a suffix from its own id before the unique index goes on.
UPDATE "allocations" a SET "receipt_no" = a."receipt_no" || '-' || upper(substr(replace(a."id"::text, '-', ''), 7, 4))
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "mode", "receipt_no" ORDER BY "created_at", "id") AS rn
  FROM "allocations" WHERE "receipt_no" IS NOT NULL
) d
WHERE a."id" = d."id" AND d.rn > 1;--> statement-breakpoint
CREATE UNIQUE INDEX "alloc_receipt_no_idx" ON "allocations" USING btree ("mode","receipt_no") WHERE "allocations"."receipt_no" is not null;
