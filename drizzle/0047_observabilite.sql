CREATE TABLE IF NOT EXISTS "job_heartbeats" (
	"id" text PRIMARY KEY NOT NULL,
	"job" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"duration_ms" integer,
	"status" text DEFAULT 'RUNNING' NOT NULL,
	"result" jsonb,
	"error" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "platform_alerts" (
	"id" text PRIMARY KEY NOT NULL,
	"dedupe_key" text NOT NULL,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"title" text NOT NULL,
	"detail" text NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"notified_at" timestamp with time zone,
	"notify_count" integer DEFAULT 0 NOT NULL,
	"notify_attempts" integer DEFAULT 0 NOT NULL,
	"notify_attempted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_heartbeats_job_started" ON "job_heartbeats" USING btree ("job","started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "platform_alerts_status" ON "platform_alerts" USING btree ("status","opened_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "platform_alerts_key" ON "platform_alerts" USING btree ("dedupe_key","opened_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "platform_alerts_open_dedupe" ON "platform_alerts" USING btree ("dedupe_key") WHERE status <> 'RESOLVED';