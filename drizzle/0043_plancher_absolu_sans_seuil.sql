-- Sans seuil de dérangement (« Couvrir les coûts de la nuit me suffit »), le plancher absolu reprend désormais les charges fixes par nuit vendue,
-- c'est-à-dire la contribution du plancher stratégique. Les modèles déjà enregistrés portaient 0 : on les aligne.
-- Idempotent : ne touche que les modèles où les deux valeurs diffèrent encore ; une seconde exécution ne trouve plus rien.
UPDATE "properties"
SET "economics" = jsonb_set("economics", '{hardContributionPerNightCents}', "economics"->'strategyContributionPerNightCents')
WHERE "economics"->'answers'->>'hardMode' = 'none'
  AND jsonb_typeof("economics"->'strategyContributionPerNightCents') = 'number'
  AND "economics"->'hardContributionPerNightCents' IS DISTINCT FROM "economics"->'strategyContributionPerNightCents';
