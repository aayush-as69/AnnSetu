ALTER TABLE "organizations" ADD COLUMN "whatsapp_opt_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "whatsapp_opt_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "integration_outbox" ADD COLUMN "mode" text DEFAULT 'live' NOT NULL;--> statement-breakpoint
ALTER TABLE "integration_outbox" ADD COLUMN "status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "integration_outbox" ADD COLUMN "channel" text;--> statement-breakpoint
ALTER TABLE "volunteers" ADD COLUMN "whatsapp_opt_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "volunteers" ADD COLUMN "whatsapp_opt_in_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "outbox_due_idx" ON "integration_outbox" USING btree ("mode","status","due");--> statement-breakpoint
UPDATE "integration_outbox" SET "status" = 'sent', "channel" = "kind" WHERE "sent" IS NOT NULL;
