CREATE TABLE IF NOT EXISTS "guest_refunds" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"property_id" text NOT NULL,
	"external_id" text NOT NULL,
	"channel" text NOT NULL,
	"reference" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"basis_cents" integer NOT NULL,
	"basis_fees_cents" integer NOT NULL,
	"confirmed_by" text NOT NULL,
	"confirmed_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "statement_imports" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"property_id" text NOT NULL,
	"channel" text NOT NULL,
	"lines" jsonb NOT NULL,
	"ignored" jsonb NOT NULL,
	"imported_by" text NOT NULL,
	"imported_by_name" text NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reservations" ADD COLUMN IF NOT EXISTS "refund_cents" integer;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "guest_refunds" ADD CONSTRAINT "guest_refunds_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "guest_refunds" ADD CONSTRAINT "guest_refunds_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "statement_imports" ADD CONSTRAINT "statement_imports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "statement_imports" ADD CONSTRAINT "statement_imports_property_id_properties_id_fk" FOREIGN KEY ("property_id") REFERENCES "public"."properties"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "guest_refunds_property_ext" ON "guest_refunds" USING btree ("property_id","external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "guest_refunds_tenant" ON "guest_refunds" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "statement_imports_property_channel" ON "statement_imports" USING btree ("property_id","channel");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "statement_imports_tenant" ON "statement_imports" USING btree ("tenant_id");--> statement-breakpoint
-- Isolation par la base (US-011) : un propriétaire ne voit que ses relevés et ses remboursements. Rejouable.
DO $$
DECLARE t text;
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nuitsignal_app') THEN RETURN; END IF;
	FOREACH t IN ARRAY ARRAY['statement_imports', 'guest_refunds'] LOOP
		EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
		EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
		EXECUTE format('CREATE POLICY tenant_isolation ON %I TO nuitsignal_app USING (tenant_id = current_setting(''app.tenant_id'', true)) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true))', t);
		EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO nuitsignal_app', t);
	END LOOP;
END $$;
