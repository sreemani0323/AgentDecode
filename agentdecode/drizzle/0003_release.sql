ALTER TABLE "traces" ADD COLUMN "release" text;--> statement-breakpoint
CREATE INDEX "traces_project_release_idx" ON "traces" USING btree ("project_id","release","started_at");