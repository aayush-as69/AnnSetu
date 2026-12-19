CREATE TABLE "uploads" (
	"key" text PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"owner_user_id" uuid,
	"purpose" text NOT NULL,
	"content_type" text NOT NULL,
	"bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attached_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "darpan_id" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "verification_doc_key" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "verification_doc_kind" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "reviewed_doc_key" text;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "volunteers" ADD COLUMN "licence_doc_key" text;--> statement-breakpoint
ALTER TABLE "volunteers" ADD COLUMN "reviewed_doc_key" text;--> statement-breakpoint
ALTER TABLE "volunteers" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "volunteers" ADD COLUMN "verified_capacity_meals" integer;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "uploads_owner_idx" ON "uploads" USING btree ("mode","owner_user_id");--> statement-breakpoint
CREATE INDEX "uploads_orphan_idx" ON "uploads" USING btree ("attached_at","created_at");--> statement-breakpoint
UPDATE "volunteers" SET "verified_capacity_meals" = "capacity_meals" WHERE "verification" = 'verified';--> statement-breakpoint
INSERT INTO "uploads" ("key", "mode", "purpose", "content_type", "bytes", "attached_at")
SELECT "photo_key", "mode", 'donation_photo', CASE WHEN "photo_key" LIKE '%.png' THEN 'image/png' WHEN "photo_key" LIKE '%.webp' THEN 'image/webp' ELSE 'image/jpeg' END, 0, now()
FROM "donations" WHERE "photo_key" IS NOT NULL ON CONFLICT DO NOTHING;
