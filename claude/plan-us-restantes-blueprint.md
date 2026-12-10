# Plan — Terminer les US restantes du Blueprint V1 (hors US-010)

Statut : plan de coordination du 10/12/2026, base `main` @ bb5e13c. Source de l'inventaire : tableau de bord « NuitSignal — Suivi du Blueprint V1 » (relevé du 10/12).
Exclu à la demande de Rosy : **US-010** (OIDC, MFA, RBAC). Hors périmètre (ce ne sont pas des US) : workflows §6.1, §6.2, §6.4, §6.5 et playbook PB-07, à lancer sur demande.

## Inventaire

| US | Statut | Ce qui manque |
|---|---|---|
| US-054 Réconciliation ±1 % | Partiel | Rapprochement détaillé limité aux logements pilotes (décision du 02/12), plan `plan-controle-pilote.md` |
| US-080 Dashboard portefeuille | Partiel | KPI Revenu net et Net RevPAN absents de `/portefeuille` |
| US-090 Écriture idempotente | Partiel | Validation sur un vrai compte PriceLabs (verrou ouvert) |
| US-091 Précondition | Partiel | Idem |
| US-092 Avant/après et reçu | Partiel | Idem |
| US-094 Alerte échec / dérive | Partiel | Notification garantie sous 15 minutes non démontrée |
| US-120 Observabilité | À faire | Seul `/api/health` existe |
| US-121 Sauvegardes | Partiel | Restauration jamais testée |
| US-122 Runbooks | À faire | — |
| US-123 RGPD | À faire | Registre, rétention, export et suppression |
| US-124 Test de charge | À faire | Pilote puis 100 logements |

## Règles appliquées à chaque PR (règles du projet)
1. Branche depuis `origin/main` à jour ; numéro de migration lu sur `origin/main` au moment du travail ; migrations **idempotentes** (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`, garde `DO $$`), vérifiées par `npm run db:idempotent` et `migrations-idempotent.test.ts`.
2. Toute nouvelle variable d'environnement est décrite au plus près de sa déclaration (code, `.env.example`, `docker-compose.yml`, README) ; Coolify refuse les valeurs vides, donc un défaut sûr quand la variable est absente.
3. Tests unitaires + base de données + E2E Playwright de bout en bout ; vérification navigateur sur ordinateur, 390 px et 360 px, sans débordement horizontal ni erreur console, captures jointes au compte rendu.
4. Gabarits HTML (pages, e-mails) responsives.
5. Relecture par un agent spécialisé avant la PR ; ses retours sont corrigés avant de pousser.
6. CI verte obligatoire avant merge ; attente calibrée sur la dernière durée de CI (~6 min).
7. Implémentation déléguée à un agent Sonnet, effort medium ; coordination, relecture et merge par Claude (Opus).

## Lots, ordre et dépendances

### Lot 1 — Petites finitions (indépendant)
- **PR 1 · US-080** : tuiles Revenu net et Net RevPAN (période affichée) sur `/portefeuille`, calculées par `metrics` comme le bilan mensuel ; même définition que le rapport certifié. E2E `portefeuille.spec.ts` étendu, mobile compris.
- **PR 2 · US-094** : garantir et prouver la notification sous 15 minutes : la surveillance « action bloquée » ne doit pas cumuler 15 min de seuil + 15 min de période (seuil ou cadence revus pour un pire cas ≤ 15 min), notification immédiate sur échec déjà en place ; test base de données à horloge simulée qui mesure le délai pire cas ; relance de notification si l'envoi a échoué (`notifiedAt` nul).

### Lot 2 — US-054 contrôle pilote (suit `plan-controle-pilote.md`, ordre impératif)
- **PR 3 · Lot 1 du plan** : contrôles automatiques de cohérence (fiche Direct recouvrant un séjour plateforme, nuits comptées deux fois, réservation à 0 €, fiches Direct en masse le même jour) en critères CONSEIL.
- **PR 4 · Lot 2 du plan** : marqueur `reconciliation_required` sur le logement (migration idempotente + activation pour les logements de Rosy à Châtillon et Évry, retrouvés en base, pas en dur). Le réglage est réservé à l'exploitant de la plateforme (`LLM_ADMIN_EMAILS`, déjà utilisé pour les droits « exploitant »), puisque l'application n'a pas de rôle administrateur d'agence (décision du 19/11). Audit à chaque changement.
- **PR 5 · Lots 3 et 4 du plan** : critère `reconciliation` bloquant pour les pilotes seulement, état « non requis » dans `activation-gates`, bandeau « Non vérifié sur relevés » pour les autres, docs, glossaire et page Méthode.

### Lot 3 — Production readiness (US-120 → US-121 → US-122)
- **PR 6 · US-120 Observabilité** : journaux JSON structurés avec identifiant de requête et de tâche ; `/api/health` détaillé (base, migrations, dernière exécution de chaque tâche planifiée, fraîcheur SuperHote/PriceLabs) et `/api/health/live` minimal pour Coolify ; battement de cœur des tâches planifiées ; alertes d'exploitation (tâche en retard, file d'erreurs qui grossit, intégration en échec répété) dans la table d'alertes et par e-mail Resend à l'exploitant ; écran « Santé de la plateforme » réservé à l'exploitant. Pas de service tiers (pas de Sentry) : tout reste sur son VPS.
- **PR 7 · US-121 Sauvegardes** : script de sauvegarde `pg_dump` chiffrée (clé en variable d'environnement), rotation, script de restauration, et **test de restauration automatisé en CI** (sauvegarde → base vierge → restauration → comptages et contrôle d'intégrité). Guide Coolify (tâche planifiée) dans la doc.
- **PR 8 · US-122 Runbooks** : `docs/runbooks/` (incident applicatif, base indisponible, restauration, SuperHote dégradé, PriceLabs dégradé, écriture PriceLabs en dérive, fuite de clé, Resend en panne), chacun relié aux alertes de la PR 6 (lien depuis l'alerte vers son runbook) et aux scripts de la PR 7. RPO 24 h / RTO 8 h du blueprint rappelés.

### Lot 4 — US-123 RGPD (une décision de Rosy attendue : durées de conservation)
- **PR 9 · Registre et rétention** : `docs/rgpd/` (registre de traitement, sous-traitants et régions : Resend, fournisseurs LLM, SuperHote, PriceLabs, hébergeur), politique de conservation ; tâche planifiée de purge/pseudonymisation des données voyageurs selon les durées validées, avec rapport à blanc avant la première purge réelle.
- **PR 10 · Droits des personnes** : export des données du compte (JSON + CSV) et suppression du compte (confirmation par mot de passe, délai de grâce, purge effective ensuite, journal d'audit conservé sous forme pseudonymisée). E-mails responsives.

### Lot 5 — US-124 test de charge (après le lot 3 pour mesurer avec l'observabilité)
- **PR 11** : jeu de données synthétique paramétrable (2 logements pilotes, puis 100 logements), script de charge (k6 ou autocannon) sur les parcours clés (portefeuille, inbox, fiche, revue quotidienne planifiée), seuils de réussite (p95 < 1,5 s pages, revue quotidienne de 100 logements dans la fenêtre prévue), exécution locale/CI uniquement (jamais sur la production ni le staging), rapport `docs/test-de-charge.md`.

### Lot 6 — US-090, 091, 092 validation sur un vrai compte PriceLabs (dernier, décision de Rosy)
Le code est en place ; manque la preuve sur un vrai compte. Ouvrir le verrou `PRICELABS_WRITE_ENABLED` touche son annonce réelle : c'est Rosy qui décide.
- **PR 12 · Écriture témoin** : un « test d'écriture » guidé dans le Centre d'intégrations : écrit sur une date lointaine un prix daté égal au prix actuel (aucun effet commercial), relit, vérifie la précondition, l'avant/après et le reçu, puis retire l'override (rollback) ; résultat tracé et affiché comme preuve US-090 à 092. Testé de bout en bout contre le faux serveur PriceLabs.
- **Validation réelle** : sur son « go », ouverture du verrou sur staging, test d'écriture sur Châtillon, preuve jointe ; puis refermeture ou maintien selon son choix.

## Suivi
Rosy est informée à la fin de chaque lot mergé ; le tableau de bord de suivi est mis à jour à la fin.
