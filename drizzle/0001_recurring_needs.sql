CREATE TABLE "ngo_recurring_needs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text NOT NULL,
	"org_id" uuid NOT NULL,
	"weekdays" smallint NOT NULL,
	"meals" integer NOT NULL,
	"window_start" time NOT NULL,
	"window_end" time NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ngo_recurring_needs" ADD CONSTRAINT "ngo_recurring_needs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ngo_recurring_needs_org_idx" ON "ngo_recurring_needs" USING btree ("mode","org_id");