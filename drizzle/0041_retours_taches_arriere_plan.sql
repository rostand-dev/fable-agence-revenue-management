CREATE TABLE IF NOT EXISTS "background_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"property_id" text,
	"user_id" text NOT NULL,
	"type" text NOT NULL,
	"scope" text DEFAULT '' NOT NULL,
	"label" text NOT NULL,
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"step_index" integer DEFAULT -1 NOT NULL,
	"input" jsonb,
	"message" text,
	"is_error" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"worker_id" text,
	"heartbeat_at" timestamp with time zone,
	"step_at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "background_jobs_tenant_user" ON "background_jobs" USING btree ("tenant_id","user_id","status");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "background_jobs_status" ON "background_jobs" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "background_jobs_active_unique" ON "background_jobs" USING btree ("tenant_id","type",coalesce(property_id, ''),"scope") WHERE status in ('QUEUED', 'RUNNING');--> statement-breakpoint
-- Isolation par la base (US-011) : un propriétaire ne voit que ses tâches. Rejouable.
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nuitsignal_app') THEN RETURN; END IF;
	ALTER TABLE background_jobs ENABLE ROW LEVEL SECURITY;
	DROP POLICY IF EXISTS tenant_isolation ON background_jobs;
	CREATE POLICY tenant_isolation ON background_jobs TO nuitsignal_app USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
	GRANT SELECT, INSERT, UPDATE, DELETE ON background_jobs TO nuitsignal_app;
END $$;
