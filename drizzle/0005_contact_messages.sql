CREATE TABLE "contact_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"kind" text,
	"message" text NOT NULL,
	"handled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "contact_messages_queue_idx" ON "contact_messages" USING btree ("mode","created_at");--> statement-breakpoint
-- Move existing messages out of the audit log, keeping only a content-free audit entry.
INSERT INTO "contact_messages" ("mode", "name", "email", "kind", "message", "created_at")
SELECT "mode", coalesce("details"->>'name', 'Unknown'), coalesce("details"->>'email', ''), "details"->>'kind', coalesce("details"->>'message', ''), "created_at"
FROM "audit_logs" WHERE "action" = 'contact.message';--> statement-breakpoint
UPDATE "audit_logs" SET "action" = 'contact.received', "actor_label" = 'public', "details" = '{}'::jsonb WHERE "action" = 'contact.message';
