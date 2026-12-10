-- US-054 : le marqueur « logement pilote » (0045) vaut faux par défaut ; les logements qui ont déjà importé au moins un relevé
-- (l'échantillon pilote actuel) le reçoivent, pour que leur rapprochement reste bloquant au déploiement.
-- Idempotente : ne touche que les lignes encore à faux ; ne pose rien sur les logements de démonstration ni sans relevé.
-- Pas d'audit en migration (pas d'acteur) : la décision est tracée ici et dans docs/epic-5-metrics-economics.md.
UPDATE "properties" p SET "reconciliation_required" = true
WHERE p."reconciliation_required" = false
  AND p."is_demo" = false
  AND EXISTS (SELECT 1 FROM "statement_imports" s WHERE s."property_id" = p."id");
