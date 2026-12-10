CREATE TABLE IF NOT EXISTS "write_witnesses" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"property_id" text NOT NULL,
	"status" text NOT NULL,
	"witness_date" date,
	"price_cents" integer,
	"listing_id" text,
	"key_hint" text,
	"started_by" text NOT NULL,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"adapter" text,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "external_writes" ALTER COLUMN "action_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "external_writes" ADD COLUMN IF NOT EXISTS "witness_id" text;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "write_witnesses" ADD CONSTRAINT "write_witnesses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "write_witnesses" ADD CONSTRAINT "write_witnesses_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "write_witnesses_property" ON "write_witnesses" USING btree ("property_id","started_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "write_witnesses_tenant" ON "write_witnesses" USING btree ("tenant_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "write_witnesses_running" ON "write_witnesses" USING btree ("property_id") WHERE status = 'RUNNING';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "external_writes_witness" ON "external_writes" USING btree ("witness_id");
--> statement-breakpoint
-- Écriture témoin : une ligne du journal des écritures vient d'une action OU d'une écriture témoin, jamais d'aucune des deux. Rejouable : contrainte posée seulement si elle manque.
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'external_writes_origin_check') THEN
		ALTER TABLE "external_writes" ADD CONSTRAINT "external_writes_origin_check" CHECK (action_id IS NOT NULL OR witness_id IS NOT NULL);
	END IF;
END $$;
--> statement-breakpoint
-- Isolation par la base (US-011), comme external_writes : le rôle applicatif lit, ajoute et met à jour, jamais ne supprime. Rejouable.
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nuitsignal_app') THEN RETURN; END IF;
	ALTER TABLE "write_witnesses" ENABLE ROW LEVEL SECURITY;
	DROP POLICY IF EXISTS tenant_isolation ON "write_witnesses";
	CREATE POLICY tenant_isolation ON "write_witnesses" TO nuitsignal_app USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
	REVOKE ALL ON "write_witnesses" FROM nuitsignal_app;
	GRANT SELECT, INSERT, UPDATE ON "write_witnesses" TO nuitsignal_app;
END $$;
