-- Sans seuil de dérangement (« Couvrir les coûts de la nuit me suffit »), le plancher absolu reprend désormais les charges fixes par nuit vendue
-- (le plus bas entre la base et les saisons du logement). Les modèles déjà enregistrés portaient 0 : on les aligne.
-- Effet voulu : le plancher absolu de ces logements passe de quelques euros à leurs charges fixes par nuit, et l'empreinte des planchers change,
-- donc les validations de planchers déjà faites repassent à confirmer. Aucune version de modèle n'est créée : c'est une correction de règle, pas une saisie.
-- Idempotent : ne touche que les modèles où la valeur cible diffère encore ; une seconde exécution ne trouve plus rien.
-- Les modèles sans couverture des charges fixes (strategyContributionPerNightCents nul) sont laissés tels quels : ils bloquent déjà ("il manque…").
UPDATE "properties" p
SET "economics" = jsonb_set(p."economics", '{hardContributionPerNightCents}', to_jsonb(t.target))
FROM (
  SELECT q."id",
         LEAST(
           (q."economics"->>'strategyContributionPerNightCents')::numeric,
           COALESCE((SELECT MIN((s->>'strategyContributionPerNightCents')::numeric) FROM jsonb_array_elements(COALESCE(q."economics"->'seasons', '[]'::jsonb)) s), (q."economics"->>'strategyContributionPerNightCents')::numeric)
         ) AS target
  FROM "properties" q
  WHERE q."economics"->'answers'->>'hardMode' = 'none'
    AND jsonb_typeof(q."economics"->'strategyContributionPerNightCents') = 'number'
) t
WHERE p."id" = t."id"
  AND (p."economics"->>'hardContributionPerNightCents') IS DISTINCT FROM t.target::text;
