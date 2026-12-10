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
ALTER TABLE "webhook_deliveries" ADD COLUMN IF NOT EXISTS "retention_checked_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_deletions_pending" ON "account_deletions" USING btree ("user_id") WHERE cancelled_at is null and purged_at is null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_deletions_due" ON "account_deletions" USING btree ("purge_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "account_deletions_token" ON "account_deletions" USING btree ("cancel_token_hash") WHERE cancel_token_hash is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "retention_runs_started" ON "retention_runs" USING btree ("started_at");--> statement-breakpoint
-- US-123 : le journal d'audit reste en ajout seul (aucune suppression, aucune troncature, aucune modification de qui a fait quoi, quand, sur quoi).
-- Une seule exception, étroite : ns_rgpd_pseudonymize_audit, appelée à la purge d'un compte dont le délai de grâce est écoulé, remplace le nom ou l'adresse
-- de la personne supprimée par la constante « [compte supprimé] », dans le résumé et dans les VALEURS (jamais les clés) du détail d'un événement.
--
-- DÉFENSE EN PROFONDEUR, PAS UNE GARANTIE ABSOLUE : le propriétaire de la base (ou un super-utilisateur) peut toujours désactiver ou remplacer ce déclencheur
-- (ALTER TABLE … DISABLE TRIGGER, CREATE OR REPLACE FUNCTION) ; aucun mécanisme en base n'y change rien. Ce qui est garanti : le rôle applicatif restreint
-- (nuitsignal_app, isolation par la base) et toute requête injectée qui ne s'exécute pas avec les droits du propriétaire ne peuvent PAS modifier le journal.
-- Pour qu'un UPDATE de audit_events soit toléré, le déclencheur exige TOUT ce qui suit :
--   1. l'appelant est le propriétaire de la vraie fonction public.ns_rgpd_pseudonymize_audit (pas un rôle restreint) ;
--   2. une variable locale à la transaction (posée par la fonction, effacée à sa sortie) désigne l'espace de la ligne modifiée ;
--   3. pg_trigger_depth() = 1 (pas d'enchaînement de déclencheurs) ;
--   4. seules les colonnes summary et payload changent (auteur, type, objet, date, espace et identifiant ne bougent jamais) ;
--   5. la DERNIÈRE ligne de la pile d'exécution (le cadre le plus extérieur) est exactement « public.ns_rgpd_pseudonymize_audit(text,text[]) » (contrôle secondaire : le texte d'une requête
--      ou d'un commentaire peut être falsifié et s'affiche dans la pile, mais jamais sur sa dernière ligne ; une fonction homonyme d'un autre schéma s'y affiche sans « public. »).
-- Et la fonction elle-même : EXECUTE retiré à PUBLIC (et jamais accordé à nuitsignal_app), search_path figé (pg_catalog, pg_temp : tout est qualifié par « public. », ce qui force
-- PostgreSQL à écrire « public.ns_rgpd_pseudonymize_audit » dans la pile d'exécution : une fonction homonyme d'un autre schéma s'y affiche sans préfixe et est refusée),
-- refus tant qu'aucune demande de suppression
-- échue (non annulée, non purgée, purge_at <= now()) n'existe pour l'espace, remplacement constant (aucun texte libre en paramètre). Rejouable.
CREATE OR REPLACE FUNCTION audit_events_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE ctx text; owner_oid oid; allowed_tenant text;
BEGIN
	IF TG_OP = 'UPDATE' AND pg_trigger_depth() = 1 THEN
		allowed_tenant := current_setting('ns.rgpd_pseudonymize_tenant', true);
		SELECT p.proowner INTO owner_oid FROM pg_proc p WHERE p.oid = to_regprocedure('public.ns_rgpd_pseudonymize_audit(text,text[])');
		GET DIAGNOSTICS ctx = PG_CONTEXT;
		IF owner_oid IS NOT NULL AND pg_has_role(current_user, owner_oid, 'MEMBER')
			AND allowed_tenant IS NOT NULL AND allowed_tenant <> '' AND NEW.tenant_id = allowed_tenant AND OLD.tenant_id = allowed_tenant
			AND (to_jsonb(NEW) - 'summary' - 'payload') = (to_jsonb(OLD) - 'summary' - 'payload')
			AND ctx ~ E'(^|\n)PL/pgSQL function public\\.ns_rgpd_pseudonymize_audit\\(text,text\\[\\]\\) line [0-9]+ at [A-Za-z ]+$' THEN
			RETURN NEW;
		END IF;
	END IF;
	RAISE EXCEPTION 'audit_events est en ajout seul : % refusé', TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$;
--> statement-breakpoint
-- Remplacement dans les VALEURS d'un jsonb (chaînes, y compris dans les tableaux et objets imbriqués) ; les clés ne sont jamais touchées. `pattern` : expression régulière déjà échappée.
CREATE OR REPLACE FUNCTION ns_rgpd_scrub_json(j jsonb, pattern text) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
	CASE jsonb_typeof(j)
		WHEN 'string' THEN RETURN to_jsonb(regexp_replace(j #>> '{}', pattern, '[compte supprimé]', 'gi'));
		WHEN 'array' THEN RETURN COALESCE((SELECT jsonb_agg(public.ns_rgpd_scrub_json(e.value, pattern) ORDER BY e.ord) FROM jsonb_array_elements(j) WITH ORDINALITY AS e(value, ord)), '[]'::jsonb);
		WHEN 'object' THEN RETURN COALESCE((SELECT jsonb_object_agg(o.key, public.ns_rgpd_scrub_json(o.value, pattern)) FROM jsonb_each(j) AS o), '{}'::jsonb);
		ELSE RETURN j;
	END CASE;
END;
$$;
--> statement-breakpoint
-- Ancienne signature (avec texte de remplacement libre) : retirée si elle existe sur une base de développement.
DROP FUNCTION IF EXISTS ns_rgpd_pseudonymize_audit(text, text[], text);
--> statement-breakpoint
-- Remplace par « [compte supprimé] » chaque occurrence (casse ignorée, bornes de mot) des textes de `p_needles` dans le résumé et dans les valeurs du détail des événements
-- d'UN espace. Textes de moins de 3 caractères ignorés (trop ambigus). Renvoie le nombre d'événements réécrits. N'ajoute, ne supprime aucun événement.
-- Refuse si l'espace n'a pas de demande de suppression échue.
CREATE OR REPLACE FUNCTION ns_rgpd_pseudonymize_audit(p_tenant text, p_needles text[]) RETURNS integer LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE needle text; pattern text; json_pattern text; changed integer := 0; n integer;
BEGIN
	IF p_tenant IS NULL OR p_tenant = '' THEN RAISE EXCEPTION 'ns_rgpd_pseudonymize_audit : espace obligatoire' USING ERRCODE = 'invalid_parameter_value'; END IF;
	IF NOT EXISTS (SELECT 1 FROM public.account_deletions d WHERE d.tenant_id = p_tenant AND d.cancelled_at IS NULL AND d.purged_at IS NULL AND d.purge_at <= now()) THEN
		RAISE EXCEPTION 'ns_rgpd_pseudonymize_audit : aucune demande de suppression échue pour cet espace' USING ERRCODE = 'insufficient_privilege';
	END IF;
	PERFORM set_config('ns.rgpd_pseudonymize_tenant', p_tenant, true);
	FOREACH needle IN ARRAY COALESCE(p_needles, ARRAY[]::text[]) LOOP
		CONTINUE WHEN needle IS NULL OR char_length(btrim(needle)) < 3;
		pattern := '(?<![[:alnum:]_])' || regexp_replace(btrim(needle), '([.\[\](){}*+?^$|\\])', '\\\1', 'g') || '(?![[:alnum:]_])';
		json_pattern := '(?<![[:alnum:]_])' || regexp_replace(substr(to_json(btrim(needle))::text, 2, char_length(to_json(btrim(needle))::text) - 2), '([.\[\](){}*+?^$|\\])', '\\\1', 'g') || '(?![[:alnum:]_])';
		UPDATE public.audit_events SET
			summary = regexp_replace(summary, pattern, '[compte supprimé]', 'gi'),
			payload = CASE WHEN payload IS NULL THEN NULL ELSE public.ns_rgpd_scrub_json(payload, pattern) END
		WHERE tenant_id = p_tenant AND (summary ~* pattern OR (payload IS NOT NULL AND payload::text ~* json_pattern));
		GET DIAGNOSTICS n = ROW_COUNT;
		changed := changed + n;
	END LOOP;
	PERFORM set_config('ns.rgpd_pseudonymize_tenant', '', true);
	RETURN changed;
END;
$$;
--> statement-breakpoint
-- Droits : ni PUBLIC ni le rôle applicatif restreint ne peuvent exécuter ces fonctions (seul le propriétaire, qui lance la tâche de conservation). Rejouable.
REVOKE EXECUTE ON FUNCTION ns_rgpd_pseudonymize_audit(text, text[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ns_rgpd_scrub_json(jsonb, text) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nuitsignal_app') THEN
		REVOKE EXECUTE ON FUNCTION ns_rgpd_pseudonymize_audit(text, text[]) FROM nuitsignal_app;
		REVOKE EXECUTE ON FUNCTION ns_rgpd_scrub_json(jsonb, text) FROM nuitsignal_app;
	END IF;
END $$;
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
