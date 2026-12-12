# Inventaire des données personnelles stockées (US-123)

Relevé fait le 10/12/2026 dans le code (`src/db/schema.ts`, adaptateurs SuperHote et PriceLabs, services d'ingestion, relevés, journal d'audit, agents, e-mails) et dans les migrations `drizzle/0000`–`0053`. Il liste **ce qui existe réellement**, pas ce que la documentation promet. Il alimente le [registre des traitements](registre-des-traitements.md) et la [politique de conservation](politique-de-conservation.md).

## Constat principal

**Aucune identité de voyageur (nom, e-mail, téléphone, adresse, pièce d'identité) n'est stockée dans une colonne, un snapshot ou une charge utile conservée.** Trois verrous, du plus fort au plus tardif (US-034, `src/lib/privacy/pii.ts`) :

1. **Minimisation à l'entrée** : une réservation SuperHote passe par une liste blanche de champs (`RESERVATION_FIELDS`, `src/lib/integrations/superhote-webhook.ts`) : identifiants, dates, nuits, canal, montants et lignes de prix. Le nom, l'e-mail, le téléphone et le nombre de voyageurs sont écartés avant toute écriture. La lecture PriceLabs (`mapReservations`) ne retient que dates, montants, canal et statut ; le relevé de plateforme (`StatementLine`) ne retient ni nom ni coordonnée.
2. **Passerelle des modèles de langage** : tout texte est passé par `maskPii` (e-mails, téléphones, IBAN, cartes, secrets) avant l'envoi. `maskPii` ne reconnaît **pas** un nom propre : l'absence de nom repose sur le point 1, pas sur ce masquage.
3. **Journaux** : `console.*` est masqué au démarrage (`installLogMasking`) ; le journal d'audit masque les clés d'identité d'un voyageur (`redactPayload`).

La pseudonymisation à 3 ans décidée le 10/12/2026 s'applique donc surtout à ce qui **pourrait** contenir une identité (texte libre, anciennes lignes antérieures à la liste blanche, source qui changerait de format) : la tâche de conservation en est le filet de sécurité et le contrôle (voir « Ce qui n'est pas protégé par construction »).

## Personnes concernées

| Personne | Rôle |
|---|---|
| Utilisateur du compte | Personne qui s'inscrit (un compte = un espace). |
| Propriétaire d'un bien | Personne ou société saisie par l'utilisateur dans « Propriétaires ». |
| Voyageur | Client final d'un séjour. Jamais identifié dans NuitSignal (voir constat). |
| Visiteur | Personne qui ouvre une page publique ou s'inscrit sans confirmer. |

## Utilisateurs du compte

| Donnée | Table.colonne | Notes |
|---|---|---|
| Nom | `users.name`, `tenants.name` (nom de l'espace, repris du nom à l'inscription), recopié dans `*_by_name` (`statement_imports.imported_by_name`, `guest_refunds.confirmed_by_name`, `statement_confirmations.confirmed_by_name`, `activation_validations.validated_by_name`) | Supprimé avec l'espace. |
| Adresse e-mail | `users.email` (unique) | Aussi dans `signup_confirmations.email` (inscription en attente **et conservée après usage** jusqu'à la purge de la tâche de conservation). |
| Mot de passe | `users.password_hash` (scrypt, sel unique ; **vide** pour un compte créé par Google), `signup_confirmations.password_hash` | Jamais exporté. |
| Identités de connexion (Google, OIDC) | `user_identities` : fournisseur (`google`), identifiant du fournisseur (`sub`), **adresse e-mail du fournisseur**, dates de liaison et de dernière connexion ; `sessions.idp_verified_at` | Rien d'autre n'est lu chez Google (ni contacts, ni jetons conservés). Supprimées avec le compte. Jamais utilisées pour relier un compte par l'e-mail. |
| Rôle, date de création | `users.role`, `users.created_at` | |
| Membres de l'espace | `users` (un espace, plusieurs comptes, un rôle chacun) | Nom, adresse, rôle et présence d'un second facteur sont visibles des membres autorisés (droit `members.manage`). **Retrait d'un membre** : son compte est supprimé (sessions, appareils reconnus, passkeys, second facteur en cascade) ; ses actions passées restent dans le journal d'audit (identifiant opaque, nom dans les anciens résumés : limite assumée). |
| Invitations | `tenant_invitations` : adresse normalisée, rôle, auteur, **hash SHA-256 du jeton** (jamais le jeton), dates d'expiration, d'acceptation, de révocation | Adresse de la personne invitée **absente du journal d'audit** avant acceptation (identifiant d'invitation seulement). Adresse envoyée à Resend pour l'e-mail d'invitation. Supprimées avec l'espace ; les invitations d'un membre retiré sont révoquées ; une invitation acceptée, révoquée ou échue est supprimée (adresse comprise) 30 jours après par la tâche de conservation. |
| Sessions, appareils reconnus | `sessions`, `remember_tokens` (hash SHA-256), `password_resets` (hash) | Aucun jeton en clair. |
| Passkeys | `webauthn_credentials` (identifiant et clé publique du justificatif, compteur, nom donné par la personne), `webauthn_challenges` (défis à usage unique, 5 min) | Aucun secret : clé publique seulement ; supprimées avec le compte. |
| Double authentification | `user_mfa_factors` (secret TOTP chiffré, dernier pas utilisé), `mfa_recovery_codes` (hash) | Aucun secret ni code en clair ; supprimés avec le compte. |
| Tentatives sensibles | `auth_attempts` | Clés hachées : ni e-mail ni adresse IP en clair. Purgées après 24 h. |
| Clés des modèles de langage | `llm_credentials.api_key_enc` (AES-256-GCM) | Secret, pas une donnée de personne ; supprimé avec l'espace. |
| Conversations avec les agents | `chat_messages.content` | **Texte libre saisi par l'utilisateur** : peut contenir n'importe quelle donnée personnelle qu'il choisit d'y écrire. |
| Journal d'audit | `audit_events.actor` (`user:<id>`), `summary` (souvent « *Prénom Nom* approuve… »), `payload` | **En ajout seul** (déclencheurs). Voir plus bas. |
| Demandes de suppression | `account_deletions` | Identifiants opaques seulement (preuve de purge). |

## Propriétaires de biens

`owners.name`, `owners.email`, `owners.notes` (texte libre) : saisis par l'utilisateur, supprimés avec l'espace. Leurs noms apparaissent dans des résumés d'audit (« crée le propriétaire… »).

## Voyageurs : ce qui existe réellement

| Où | Contenu réel | Identité ? |
|---|---|---|
| `reservations`, `reservation_nights` | Dates, nuits, canal, montants (centimes), statut, identifiant de réservation côté SuperHote/PriceLabs (`external_id`, `platform_ref`) | **Non.** Les identifiants de réservation sont des références techniques ; ils permettent à la plateforme d'origine, pas à NuitSignal, de retrouver la personne. |
| `reservation_changes` (ajout seul) | Avant/après d'une réservation (dates, canal, statut, montants) | Non (type `Snap`, sans champ d'identité). |
| `webhook_deliveries.payload` | Liste blanche de la réservation SuperHote ; `price_details` et `host_fees` portent des **libellés de lignes de prix** (texte libre de la source) | Non par construction ; texte libre résiduel possible. `error` : message d'erreur (masqué). |
| `source_snapshots.payload` (ajout seul) | Réponses PriceLabs : prix, marché, configuration d'annonce (types `PRICING`, `MARKET`, `CONFIG`) | Non. Aucune lecture de réservation n'est snapshotée. |
| `statement_imports.lines` | Référence de réservation de la plateforme, nom de **l'annonce**, dates, montants, **libellés de régularisation** (texte libre du relevé) | Non pour la référence ; libellés de régularisation = texte libre résiduel. |
| `guest_refunds`, `statement_confirmations` | Référence de réservation de la plateforme, montants, nom de la personne qui confirme | Non (référence technique). |
| `background_jobs.input` | **Texte brut du fichier de relevé** pendant l'import | **Oui, possible** : un relevé Airbnb ou Booking.com peut citer le voyageur. Le texte est effacé à la fin de la tâche (réussite, échec ou interruption, `src/lib/services/jobs.ts`) ; la tâche de conservation efface en plus tout reste de plus de 7 jours. |
| `agent_runs`, `chat_messages` | Résumés, traces et réponses des agents ; échanges de l'utilisateur | Non par construction (entrées minimisées et masquées) ; `chat_messages.content` reste du texte libre. |
| Journaux du serveur | Masqués (`installLogMasking`) | Non. |

## Tables en ajout seul, protégées par la base

| Table | Protection | Identité d'un voyageur ? | Identité d'un utilisateur ? |
|---|---|---|---|
| `audit_events` | Déclencheurs : aucune modification, suppression ni troncature (migration 0009) | Non : `redactPayload` masque les clés d'identité d'un voyageur à l'écriture | **Oui** : `summary` cite le nom de l'utilisateur et parfois d'un propriétaire |
| `source_snapshots` | Déclencheur d'immuabilité (suppression admise seulement en cascade avec le logement ou l'espace) | Non | Non |
| `reservation_changes`, `economic_model_versions`, `strategy_versions`, `activation_validations`, `external_writes` | Le rôle applicatif n'a que `SELECT` et `INSERT` | Non | `*_by_name` : nom de l'utilisateur |

**Solution retenue** (la plus sûre, sans lever aucune protection) :

- *Pour l'avenir* : pseudonymisation **à l'écriture** (aucune identité n'entre) : liste blanche à l'ingestion ; `recordAudit` masque les clés d'identité ; depuis cette US, `recordSnapshot` pseudonymise aussi les clés d'identité avant d'écrire un snapshot (il ne pourra plus être corrigé).
- *Pour l'existant d'un voyageur* : la tâche de conservation **contrôle** ces trois tables et compte, dans son rapport, les enregistrements échus qui porteraient une clé d'identité non neutralisée. Elle ne les modifie jamais. Si le compteur n'est pas nul, la correction se fait par une **migration contrôlée, relue et journalisée** (modèle : la fonction ci-dessous), jamais en désactivant un déclencheur.
- *Pour l'existant d'un utilisateur supprimé* : la fonction SQL `ns_rgpd_pseudonymize_audit(espace, textes)` (migration 0048) réécrit uniquement `summary` et `payload` d'un espace, par la constante `[compte supprimé]` (aucun texte de remplacement libre en paramètre), dans le résumé et dans les **valeurs** du détail (jamais les clés), aux bornes des mots. Elle **refuse** tant que l'espace n'a pas de demande de suppression échue (non annulée, non purgée, `purge_at <= now()`), n'est exécutable ni par `PUBLIC` ni par le rôle `nuitsignal_app`, et a un `search_path` figé. Le déclencheur n'admet un `UPDATE` que si : l'appelant est le propriétaire de la vraie fonction, une variable locale à la transaction posée par la fonction désigne l'espace, `pg_trigger_depth() = 1`, seules `summary` et `payload` changent, et la dernière ligne de la pile d'exécution est `public.ns_rgpd_pseudonymize_audit`. Un `UPDATE` direct, un `DO` avec un commentaire imitant la pile, une fonction homonyme d'un autre schéma, le rôle applicatif, un `DELETE` ou un `TRUNCATE` sont refusés (testé en base). L'auteur (`actor`), le type, l'objet et la date ne changent jamais : la chaîne d'événements reste intacte.

  **Limite, dite honnêtement : c'est une défense en profondeur, pas une garantie absolue.** Le propriétaire de la base (ou un super-utilisateur) peut toujours désactiver le déclencheur (`ALTER TABLE … DISABLE TRIGGER`) ou le remplacer ; aucun mécanisme en base n'y change rien. Ce qui est garanti : une requête injectée qui ne s'exécute pas avec les droits du propriétaire (rôle `nuitsignal_app`) ne peut pas modifier le journal ; un oubli ou une faute de code ne le peut pas non plus.

## Ce qui n'est pas protégé par construction

- Texte libre de l'utilisateur : `chat_messages.content`, `owners.notes`, libellés de régularisation d'un relevé, libellés de lignes de prix d'une livraison SuperHote. L'utilisateur reste responsable de ce qu'il saisit ; l'écran de saisie ne l'avertit pas aujourd'hui (amélioration possible).
- `maskPii` ne reconnaît pas un nom propre : un nom saisi dans le chat part tel quel vers le modèle de langage choisi, avec la clé de l'utilisateur. L'avertissement affiché pour Agnes AI (« les noms et coordonnées des voyageurs sont masqués avant chaque envoi ») est exact pour les e-mails et téléphones, **pas pour un nom** : à reformuler (voir « À valider »).

## À valider

- Les identifiants de réservation de la plateforme (`external_id`, `platform_ref`, `reference`) restent conservés au-delà de 3 ans : validation juridique de leur caractère « indirectement identifiant ».
- Reformulation de l'avertissement sur le masquage des noms (ci-dessus).
