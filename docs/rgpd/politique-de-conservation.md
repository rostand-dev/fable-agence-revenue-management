# Politique de conservation

> **Statut : les deux durées de la première partie sont une décision de la propriétaire du produit (10/12/2026) ; le reste est une proposition technique à valider juridiquement.** Le code n'applique automatiquement que les durées décidées (marquées « appliqué »).

## Décision de la propriétaire (10/12/2026)

1. **L'identité du voyageur** (nom, e-mail, téléphone et toute donnée directement identifiante) est **pseudonymisée 3 ans après la date de départ du séjour**. Les **montants, dates, nuits et canal sont conservés**.
2. **Un compte supprimé est purgé définitivement 30 jours après la demande** (délai de grâce, annulable).

Constantes dans le code : `TRAVELLER_RETENTION_YEARS = 3` et `ACCOUNT_DELETION_GRACE_DAYS = 30` (`src/lib/privacy/retention.ts`).

## Tableau par catégorie

| Catégorie | Durée | Mécanisme | État |
|---|---|---|---|
| Identité d'un voyageur (aucune n'est stockée aujourd'hui, voir [inventaire](inventaire-donnees.md)) : dans une livraison SuperHote conservée, un libellé de relevé, un texte libre rattaché à un séjour | 3 ans après le départ du séjour, puis pseudonymisée (pseudonyme déterministe et irréversible, `ps_…`) | Tâche de conservation (`src/lib/services/retention.ts`) | **Appliqué** (rapport seul tant que `RETENTION_MODE` n'est pas `active`) : seule la pseudonymisation des voyageurs dépend de cette variable |
| Montants, dates, nuits, canal, références techniques de réservation | Durée du compte | — | Conservé (décision) |
| Compte supprimé (espace, logements, réservations, décisions, clés, conversations) | Purge 30 jours après la demande | `purgeAccount` par la tâche de conservation | **Appliqué, quel que soit `RETENTION_MODE`** : la purge est demandée par la personne, elle ne dépend pas du mode ; entre l'échéance et la purge (au plus un passage), la connexion est refusée (« Compte en cours de suppression définitive ») |
| Journal d'audit d'un compte supprimé | Conservé **sans nom ni adresse** ; durée finale à fixer | Fonction `ns_rgpd_pseudonymize_audit` (migration 0048), refusée tant qu'aucune demande de suppression n'est échue pour l'espace ; remplacement constant `[compte supprimé]`, dans le résumé et les valeurs du détail (jamais les clés), aux bornes des mots | Pseudonymisation **appliquée** ; durée **à valider** (aucun effacement automatique : la table est en ajout seul) |
| Texte brut d'un relevé importé (`background_jobs.input`) | Effacé à la fin de la tâche ; reste de plus de 7 jours effacé par la tâche | `jobs.ts` + tâche de conservation | **Appliqué** |
| Invitation d'équipe (`tenant_invitations` : adresse invitée, rôle, hash du jeton) | En attente : jusqu'à expiration (7 jours par défaut, `INVITATION_VALID_DAYS`). Acceptée, révoquée ou échue : **ligne supprimée 30 jours après** (adresse comprise) | Tâche de conservation (catégorie `invitations_closes`) ; suppression en cascade avec l'espace ; invitations d'un membre retiré révoquées | **Appliqué** (proposition technique, à valider). L'adresse n'est jamais au journal d'audit avant acceptation ; l'e-mail d'invitation a transité par Resend |
| Inscription en attente ou consommée (`signup_confirmations` : e-mail, nom, mot de passe haché) | 7 jours après l'usage ou l'expiration | Tâche de conservation | **Appliqué** (proposition technique, à valider) |
| Tentatives de connexion (hachées) | 24 h | `purgeOldAttempts` | Appliqué (existant) |
| Sessions expirées, jetons de réinitialisation, appareils reconnus | Jusqu'à expiration (30 min à 90 jours) | Existant | Appliqué (existant) |
| Snapshots immuables des lectures PriceLabs | Durée du compte ; supprimés en cascade avec le logement ou l'espace | Déclencheur d'immuabilité | Existant ; durée **à valider** |
| Conversations avec les agents, traces d'agents | Durée du compte | — | **À valider** (proposition : 12 mois glissants, non appliqué) |
| Rapports de la tâche de conservation (`retention_runs`) | Conservés (nombres seulement, aucune donnée personnelle) | — | Appliqué |
| Preuves de suppression (`account_deletions`) | Conservées : identifiants opaques, aucune donnée personnelle | — | Appliqué |
| Sauvegardes de la base (hébergeur) | **À confirmer** : une suppression n'est effective dans les sauvegardes qu'à leur rotation | — | **À valider** |
| E-mails chez Resend | **À confirmer** | — | **À valider** |

## Calcul des échéances

- Un séjour est à pseudonymiser le jour où sa date de départ + 3 ans est atteinte (`pseudonymizationDue`). Un départ le 29 février donne le 1er mars : l'échéance n'est jamais avancée.
- La purge d'un compte est due à `demande + 30 jours` (`accountPurgeAt`).

## Tâche planifiée de conservation

- **Tâche à part** (`retention`, avec son battement de cœur dans `job_heartbeats` comme les autres tâches, visible dans « Santé de la plateforme »), hors du planificateur des lectures et des revues : un contrôle par heure, mais elle n'agit **qu'une fois par jour** (verrou en base : deux serveurs n'en lancent jamais deux). Chaque passage est une ligne de `retention_runs` avec son **battement de cœur** (`heartbeat_at`, mis à jour entre deux catégories) ; un passage dont le battement a plus de 30 minutes est considéré arrêté et remplacé.
- **Rapport à blanc par défaut pour les voyageurs.** `RETENTION_MODE` absente, vide ou inconnue : le passage **ne pseudonymise rien** et ne fait que compter. `RETENTION_MODE=active` : il pseudonymise l'identité des voyageurs (et efface les restes de textes de relevés et d'inscriptions). **La purge des comptes dont le délai de grâce est écoulé ne dépend pas de cette variable** : c'est la personne qui l'a demandée. Passer de l'un à l'autre déclenche un nouveau passage sans attendre 24 h. Une valeur inconnue (par exemple `true`) n'est jamais prise pour une activation, elle est signalée dans le rapport.
- **Rapport visible de l'exploitant** (adresses de `LLM_ADMIN_EMAILS`) : Paramètres › Compte & sécurité › « Conservation des données (exploitant) » : nombre d'enregistrements concernés par catégorie, sans aucune donnée personnelle.
- **Mémoire et durée bornées** : les livraisons SuperHote et les relevés sont lus **par pages** (clé `id`), le filtre est fait **en SQL**, une transaction par lot ; une livraison terminée et examinée porte un marqueur (`webhook_deliveries.retention_checked_at`) et n'est plus relue (en rapport à blanc rien n'est marqué : les livraisons échues sont relues, par pages) ; les contrôles des tables en ajout seul (expressions régulières) se font **par tranches de 20 000 lignes et au plus une fois par semaine** (la valeur de la semaine précédente est reprise, avec sa date).
- **Idempotente** : un second passage actif ne trouve plus rien à faire (les pseudonymes sont reconnus et laissés tels quels).
- **Tables en ajout seul** (journal d'audit, snapshots, historique des changements de réservation) : la tâche ne les modifie jamais ; elle les **contrôle** et le rapport signale tout enregistrement échu qui porterait une clé d'identité de voyageur (catégorie « contrôle »). Voir la solution détaillée dans l'[inventaire](inventaire-donnees.md).
- **Mise en service** : 1) déployer (rapport seul) ; 2) lire le rapport au moins une semaine ; 3) poser `RETENTION_MODE=active` dans Coolify pour la pseudonymisation des voyageurs. Les demandes de suppression de compte sont, elles, purgées à l'échéance **dès la mise en ligne**, sans attendre l'activation.

## À valider juridiquement

1. Durée du journal d'audit pseudonymisé et de ses éventuelles sauvegardes.
2. Durée des conversations avec les agents et des traces d'agents.
3. Durée de conservation des sauvegardes et effet d'une suppression sur elles.
4. Caractère identifiant des références de réservation de la plateforme au-delà de 3 ans (pseudonymiser aussi `external_id`, `platform_ref` et `reference` ?).
5. Délai de 7 jours pour les inscriptions consommées et les textes bruts de relevé.
