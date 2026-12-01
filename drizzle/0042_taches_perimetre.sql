DROP INDEX IF EXISTS "background_jobs_active_unique";--> statement-breakpoint
ALTER TABLE "background_jobs" ADD COLUMN IF NOT EXISTS "scope" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "background_jobs_active_unique" ON "background_jobs" USING btree ("tenant_id","type",coalesce(property_id, ''),"scope") WHERE status in ('QUEUED', 'RUNNING');