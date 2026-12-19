ALTER TABLE "leads" ADD COLUMN "operator_id" uuid;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "operator_name" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "contact_stage" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "contact_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "invite_hash" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "invite_expires" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "service_windows" jsonb;