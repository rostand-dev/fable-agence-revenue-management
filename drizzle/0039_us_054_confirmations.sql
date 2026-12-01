CREATE TABLE IF NOT EXISTS "statement_confirmations" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"property_id" text NOT NULL,
	"external_id" text NOT NULL,
	"channel" text NOT NULL,
	"reference" text NOT NULL,
	"kind" text NOT NULL,
	"tax_cents" integer NOT NULL,
	"check_in" date NOT NULL,
	"check_out" date NOT NULL,
	"line_amount_cents" integer NOT NULL,
	"line_commission_cents" integer,
	"line_payment_fee_cents" integer,
	"line_tax_withheld_cents" integer,
	"line_payout_cents" integer,
	"source_status" text NOT NULL,
	"source_gross_room_cents" integer NOT NULL,
	"source_cleaning_cents" integer,
	"source_commission_cents" integer,
	"source_payment_fee_cents" integer,
	"source_city_tax_cents" integer,
	"confirmed_by" text NOT NULL,
	"confirmed_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN IF NOT EXISTS "amounts_from_statement" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "statement_confirmations" ADD CONSTRAINT "statement_confirmations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "statement_confirmations" ADD CONSTRAINT "statement_confirmations_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "statement_confirmations_property_ext_kind" ON "statement_confirmations" USING btree ("property_id","external_id","kind");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_confirmations_tenant" ON "statement_confirmations" USING btree ("tenant_id");--> statement-breakpoint
-- Isolation par la base (US-011) : un propriétaire ne voit que ses confirmations. Rejouable.
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nuitsignal_app') THEN RETURN; END IF;
	ALTER TABLE statement_confirmations ENABLE ROW LEVEL SECURITY;
	DROP POLICY IF EXISTS tenant_isolation ON statement_confirmations;
	CREATE POLICY tenant_isolation ON statement_confirmations TO nuitsignal_app USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
	GRANT SELECT, INSERT, UPDATE, DELETE ON statement_confirmations TO nuitsignal_app;
END $$;
