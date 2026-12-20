CREATE TABLE "throttle_buckets" (
	"bucket" text PRIMARY KEY NOT NULL,
	"hits" timestamp with time zone[] NOT NULL,
	"expires" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "throttle_expiry_idx" ON "throttle_buckets" USING btree ("expires");