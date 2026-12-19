CREATE INDEX "alloc_recipient_idx" ON "allocations" USING btree ("recipient_org_id");--> statement-breakpoint
CREATE INDEX "don_donor_idx" ON "donations" USING btree ("mode","donor_org_id");--> statement-breakpoint
CREATE INDEX "don_photo_idx" ON "donations" USING btree ("photo_key");--> statement-breakpoint
CREATE INDEX "pwreset_token_idx" ON "password_resets" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "pwreset_user_idx" ON "password_resets" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "trans_evidence_key_idx" ON "state_transitions" USING btree (("evidence"->>'evidenceKey'));