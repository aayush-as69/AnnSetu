CREATE TABLE "allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text DEFAULT 'live' NOT NULL,
	"donation_id" uuid NOT NULL,
	"recipient_org_id" uuid NOT NULL,
	"volunteer_id" uuid,
	"meals" integer NOT NULL,
	"state" text DEFAULT 'RESERVED' NOT NULL,
	"distance_km" real,
	"eta_minutes" integer,
	"score" real,
	"explanation" jsonb,
	"feasibility" jsonb,
	"reserved_until" timestamp with time zone,
	"recipient_accepted_at" timestamp with time zone,
	"picked_meals" integer,
	"accepted_meals" integer,
	"rejected_meals" integer,
	"rejection_reason" text,
	"excluded_volunteer_ids" uuid[] DEFAULT ARRAY[]::uuid[] NOT NULL,
	"delay_minutes" integer,
	"delay_note" text,
	"receipt_no" text,
	"picked_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"correlation_id" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alloc_meals_pos" CHECK ("allocations"."meals" > 0)
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"actor_id" text,
	"actor_role" text,
	"actor_label" text,
	"action" text NOT NULL,
	"resource_type" text,
	"resource_id" text,
	"details" jsonb,
	"correlation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"area" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"lat" double precision,
	"lng" double precision,
	"address" text,
	"landmark" text
);
--> statement-breakpoint
CREATE TABLE "demand_log" (
	"mode" text NOT NULL,
	"org_id" uuid NOT NULL,
	"day" text NOT NULL,
	"meals" integer NOT NULL,
	CONSTRAINT "demand_log_mode_org_id_day_pk" PRIMARY KEY("mode","org_id","day")
);
--> statement-breakpoint
CREATE TABLE "donations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text DEFAULT 'live' NOT NULL,
	"branch_id" uuid,
	"donor_org_id" uuid NOT NULL,
	"created_by_user_id" uuid,
	"title" text NOT NULL,
	"occasion" text,
	"category" text DEFAULT 'cooked_meals' NOT NULL,
	"items_description" text,
	"meals_total" integer NOT NULL,
	"meals_available" integer NOT NULL,
	"meals_written_off" integer DEFAULT 0 NOT NULL,
	"weight_kg" real,
	"state" text DEFAULT 'DRAFT' NOT NULL,
	"prepared_at" timestamp with time zone,
	"use_by_at" timestamp with time zone,
	"storage" text,
	"temp_c" real,
	"packaging" text,
	"dietary" text,
	"allergens" text[],
	"pickup_from" timestamp with time zone,
	"pickup_until" timestamp with time zone,
	"pickup_lat" double precision,
	"pickup_lng" double precision,
	"pickup_area" text,
	"pickup_address" text,
	"pickup_precise" boolean DEFAULT false NOT NULL,
	"hold_kind" text,
	"hold_reason" text,
	"screening" jsonb,
	"match_summary" jsonb,
	"excluded_org_ids" uuid[] DEFAULT ARRAY[]::uuid[] NOT NULL,
	"photo_key" text,
	"scenario_key" text,
	"correlation_id" text,
	"version" integer DEFAULT 0 NOT NULL,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "don_available_nonneg" CHECK ("donations"."meals_available" >= 0),
	CONSTRAINT "don_available_le_total" CHECK ("donations"."meals_available" <= "donations"."meals_total")
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"status" integer,
	"response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_scope_key_pk" PRIMARY KEY("scope","key")
);
--> statement-breakpoint
CREATE TABLE "monthly_reports" (
	"mode" text NOT NULL,
	"org_id" uuid NOT NULL,
	"month" text NOT NULL,
	"summary" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "monthly_reports_mode_org_id_month_pk" PRIMARY KEY("mode","org_id","month")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text NOT NULL,
	"org_id" uuid,
	"volunteer_id" uuid,
	"role" text,
	"channel" text DEFAULT 'in_app' NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text DEFAULT 'live' NOT NULL,
	"kind" text NOT NULL,
	"subtype" text NOT NULL,
	"name" text NOT NULL,
	"contact_name" text,
	"phone" text,
	"email" text,
	"area" text,
	"city" text,
	"address" text,
	"lat" double precision,
	"lng" double precision,
	"verification" text DEFAULT 'pending' NOT NULL,
	"verification_note" text,
	"owner_user_id" uuid,
	"fssai_license" text,
	"plan" text DEFAULT 'community',
	"capacity_meals_per_day" integer DEFAULT 0 NOT NULL,
	"capacity_remaining" integer DEFAULT 0 NOT NULL,
	"demand_meals" integer DEFAULT 0 NOT NULL,
	"open_from" text DEFAULT '08:00',
	"open_to" text DEFAULT '22:00',
	"dietary_accepts" text[] DEFAULT ARRAY['veg']::text[] NOT NULL,
	"allows_hot_food" boolean DEFAULT true NOT NULL,
	"requires_sealed_packaging" boolean DEFAULT false NOT NULL,
	"max_hours_since_prep" integer,
	"requirements_note" text,
	"reliability" real DEFAULT 0.9 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_demand_nonneg" CHECK ("organizations"."demand_meals" >= 0),
	CONSTRAINT "org_capacity_nonneg" CHECK ("organizations"."capacity_remaining" >= 0)
);
--> statement-breakpoint
CREATE TABLE "integration_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"due" timestamp with time zone DEFAULT now() NOT NULL,
	"sent" timestamp with time zone,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "password_resets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"mode" text NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_mode_key_pk" PRIMARY KEY("mode","key")
);
--> statement-breakpoint
CREATE TABLE "state_transitions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"donation_id" uuid,
	"from_state" text,
	"to_state" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"actor_label" text,
	"reason" text NOT NULL,
	"evidence" jsonb,
	"correlation_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"external_id" text,
	"status" text NOT NULL,
	"url" text,
	"updated_at" timestamp with time zone DEFAULT now(),
	CONSTRAINT "subscriptions_external_id_unique" UNIQUE("external_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text DEFAULT 'live' NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"password_hash" text,
	"role" text NOT NULL,
	"org_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verification_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text NOT NULL,
	"allocation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"used_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "volunteers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text DEFAULT 'live' NOT NULL,
	"user_id" uuid,
	"name" text NOT NULL,
	"phone" text,
	"verification" text DEFAULT 'pending' NOT NULL,
	"verification_note" text,
	"id_type" text,
	"id_last4" text,
	"vehicle" text DEFAULT 'bike' NOT NULL,
	"capacity_meals" integer DEFAULT 30 NOT NULL,
	"area" text,
	"lat" double precision,
	"lng" double precision,
	"available" boolean DEFAULT false NOT NULL,
	"reliability" real DEFAULT 0.9 NOT NULL,
	"completed_count" integer DEFAULT 0 NOT NULL,
	"cancelled_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_donation_id_donations_id_fk" FOREIGN KEY ("donation_id") REFERENCES "public"."donations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_recipient_org_id_organizations_id_fk" FOREIGN KEY ("recipient_org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_volunteer_id_volunteers_id_fk" FOREIGN KEY ("volunteer_id") REFERENCES "public"."volunteers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branches" ADD CONSTRAINT "branches_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demand_log" ADD CONSTRAINT "demand_log_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_donor_org_id_organizations_id_fk" FOREIGN KEY ("donor_org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donations" ADD CONSTRAINT "donations_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "monthly_reports" ADD CONSTRAINT "monthly_reports_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_volunteer_id_volunteers_id_fk" FOREIGN KEY ("volunteer_id") REFERENCES "public"."volunteers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verification_tokens" ADD CONSTRAINT "verification_tokens_allocation_id_allocations_id_fk" FOREIGN KEY ("allocation_id") REFERENCES "public"."allocations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "volunteers" ADD CONSTRAINT "volunteers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alloc_mode_state_idx" ON "allocations" USING btree ("mode","state");--> statement-breakpoint
CREATE INDEX "alloc_donation_idx" ON "allocations" USING btree ("donation_id");--> statement-breakpoint
CREATE INDEX "alloc_volunteer_idx" ON "allocations" USING btree ("volunteer_id");--> statement-breakpoint
CREATE INDEX "audit_mode_idx" ON "audit_logs" USING btree ("mode","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "branch_name" ON "branches" USING btree ("mode","org_id","name");--> statement-breakpoint
CREATE INDEX "don_mode_state_idx" ON "donations" USING btree ("mode","state");--> statement-breakpoint
CREATE INDEX "notif_mode_org_idx" ON "notifications" USING btree ("mode","org_id");--> statement-breakpoint
CREATE INDEX "notif_mode_vol_idx" ON "notifications" USING btree ("mode","volunteer_id");--> statement-breakpoint
CREATE INDEX "org_mode_kind_idx" ON "organizations" USING btree ("mode","kind");--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "trans_entity_idx" ON "state_transitions" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "trans_don_idx" ON "state_transitions" USING btree ("donation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_mode_email_uq" ON "users" USING btree ("mode","email");--> statement-breakpoint
CREATE INDEX "tok_alloc_idx" ON "verification_tokens" USING btree ("allocation_id","kind");--> statement-breakpoint
CREATE INDEX "vol_mode_idx" ON "volunteers" USING btree ("mode");