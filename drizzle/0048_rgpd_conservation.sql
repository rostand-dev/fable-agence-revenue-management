CREATE TABLE IF NOT EXISTS "account_deletions" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"purge_at" timestamp with time zone NOT NULL,
	"cancel_token_hash" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_via" text,
	"purged_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "retention_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"mode" text DEFAULT 'REPORT' NOT NULL,
	"ok" boolean DEFAULT false NOT NULL,
	"report" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_deletions_pending" ON "account_deletions" USING btree ("user_id") WHERE cancelled_at is null and purged_at is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_deletions_due" ON "account_deletions" USING btree ("purge_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_deletions_token" ON "account_deletions" USING btree ("cancel_token_hash") WHERE cancel_token_hash is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retention_runs_started" ON "retention_runs" USING btree ("started_at");--> statement-breakpoint
-- US-123 : le journal d'audit reste en ajout seul (aucune suppression, aucune troncature, aucune modification de qui a fait quoi, quand, sur quoi).
-- Une seule exception, étroite et vérifiable : la fonction ns_rgpd_pseudonymize_audit ci-dessous, appelée à la purge d'un compte, peut réécrire
-- le texte (`summary`) et le détail (`payload`) d'un événement pour en retirer le nom ou l'adresse de la personne supprimée. Le déclencheur
-- reconnaît cet appel à la pile d'exécution (PG_CONTEXT) : un UPDATE direct, même du propriétaire de la base, reste refusé. Rejouable.
CREATE OR REPLACE FUNCTION audit_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ctx text;
BEGIN
	IF TG_OP = 'UPDATE' THEN
		GET DIAGNOSTICS ctx = PG_CONTEXT;
		IF position('function ns_rgpd_pseudonymize_audit(' in ctx) > 0
			AND NEW.id = OLD.id AND NEW.tenant_id = OLD.tenant_id AND NEW.actor = OLD.actor AND NEW.type = OLD.type
			AND NEW.entity = OLD.entity AND NEW.entity_id = OLD.entity_id AND NEW.created_at = OLD.created_at THEN
			RETURN NEW;
		END IF;
	END IF;
	RAISE EXCEPTION 'audit_events est en ajout seul : % refusé', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$;
--> statement-breakpoint
-- Remplace par `p_replacement` chaque occurrence (sans tenir compte de la casse) des textes de `p_needles` dans le résumé et le détail des événements d'UN espace.
-- Les textes de moins de 3 caractères sont ignorés (trop ambigus). Renvoie le nombre d'événements modifiés. N'ajoute, ne supprime aucun événement.
CREATE OR REPLACE FUNCTION ns_rgpd_pseudonymize_audit(p_tenant text, p_needles text[], p_replacement text) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE needle text; pattern text; json_pattern text; changed integer := 0; n integer;
BEGIN
	IF p_tenant IS NULL OR p_tenant = '' THEN RAISE EXCEPTION 'ns_rgpd_pseudonymize_audit : espace obligatoire'; END IF;
	FOREACH needle IN ARRAY COALESCE(p_needles, ARRAY[]::text[]) LOOP
		CONTINUE WHEN needle IS NULL OR char_length(btrim(needle)) < 3;
		pattern := regexp_replace(btrim(needle), '([.\[\](){}*+?^$|\\])', '\\\1', 'g');
		json_pattern := regexp_replace(substr(to_json(btrim(needle))::text, 2, char_length(to_json(btrim(needle))::text) - 2), '([.\[\](){}*+?^$|\\])', '\\\1', 'g');
		UPDATE audit_events SET
			summary = regexp_replace(summary, pattern, p_replacement, 'gi'),
			payload = CASE WHEN payload IS NULL THEN NULL ELSE regexp_replace(payload::text, json_pattern, p_replacement, 'gi')::jsonb END
		WHERE tenant_id = p_tenant AND (summary ~* pattern OR (payload IS NOT NULL AND payload::text ~* json_pattern));
		GET DIAGNOSTICS n = ROW_COUNT;
		changed := changed + n;
	END LOOP;
	RETURN changed;
END;
$$;
--> statement-breakpoint
-- Isolation par la base (US-011) : une demande de suppression n'est visible que de son espace. Rejouable.
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nuitsignal_app') THEN RETURN; END IF;
	ALTER TABLE account_deletions ENABLE ROW LEVEL SECURITY;
	DROP POLICY IF EXISTS tenant_isolation ON account_deletions;
	CREATE POLICY tenant_isolation ON account_deletions TO nuitsignal_app USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
	GRANT SELECT, INSERT, UPDATE ON account_deletions TO nuitsignal_app;
END $$;
