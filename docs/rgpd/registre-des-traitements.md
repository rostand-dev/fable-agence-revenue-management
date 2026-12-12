# Registre des traitements (RGPD art. 30) : NuitSignal

> **Statut : projet technique, à faire valider juridiquement avant commercialisation.** Les finalités, bases légales et durées ci-dessous décrivent ce que le produit fait réellement (voir l'[inventaire](inventaire-donnees.md)). Le choix des bases légales, le rôle (responsable de traitement ou sous-traitant) et la qualification des destinataires relèvent d'un avis juridique.

**Responsable de traitement** : à renseigner (société éditrice, adresse, contact, DPO s'il y en a un). *À compléter avant mise en production.*

**Rôles** (à valider) : pour les données du **compte** (utilisateur, propriétaires saisis), l'éditeur est responsable de traitement. Pour les données des **réservations de l'utilisateur** (dates, montants, canal ; pas d'identité de voyageur), l'éditeur agit probablement en **sous-traitant** de l'utilisateur : un contrat de sous-traitance (DPA) à proposer aux clients est donc à prévoir.

**Document de référence de cette US** (Blueprint §16.3) : le revenue management n'a pas besoin du nom complet du voyageur ; les agents travaillent sur des identifiants pseudonymisés. Reste à définir avant commercialisation : registre (ce document), DPA des sous-traitants ([sous-traitants et régions](sous-traitants-et-regions.md)), région de données, durées ([conservation](politique-de-conservation.md)), export et suppression ([droits](droits-des-personnes.md)), processus d'incident ([incident](incident-violation-de-donnees.md)).

## Traitements

| № | Traitement | Finalité | Base légale (à valider) | Personnes | Catégories de données | Destinataires | Durée |
|---|---|---|---|---|---|---|---|
| T1 | Gestion du compte et authentification | Créer et sécuriser l'accès à l'espace de l'utilisateur | Exécution du contrat | Utilisateurs | Nom, e-mail, mot de passe haché, rôle, sessions, appareils reconnus, membres de l'espace et invitations (adresse invitée, rôle, hash du jeton) | Hébergeur, Resend (e-mails) | Durée du compte ; purge 30 jours après une demande de suppression |
| T2 | E-mails transactionnels | Confirmer l'inscription, réinitialiser le mot de passe, alerter (exécution PriceLabs), confirmer une suppression, inviter un membre, prévenir d'un changement de rôle ou d'un retrait | Exécution du contrat ; intérêt légitime (sécurité) | Utilisateurs | Adresse e-mail, prénom, contenu du message | Resend | Conservation chez Resend selon son contrat : **à confirmer** |
| T3 | Lecture des réservations (SuperHote, PriceLabs) | Calculer l'occupation, le revenu net et les opportunités de prix | Exécution du contrat | Voyageurs (indirectement), utilisateurs | Dates, nuits, canal, montants, références de réservation ; **aucune identité de voyageur** | SuperHote, PriceLabs (sources), hébergeur | Réservations : durée du compte. Identité éventuelle : pseudonymisée 3 ans après le départ |
| T4 | Boîte de réception des webhooks | Ne perdre aucune livraison et pouvoir la rejouer | Exécution du contrat | Voyageurs (indirectement) | Liste blanche d'une réservation, résultat du traitement | Hébergeur | Durée du compte ; identité éventuelle pseudonymisée 3 ans après le départ |
| T5 | Snapshots des lectures PriceLabs | Preuve de ce que la source a répondu (traçabilité, blueprint §7.4) | Intérêt légitime (preuve, intégrité) | Utilisateurs | Prix, marché, configuration d'annonce | Hébergeur | Durée du compte (immuables ; suppression en cascade avec l'espace) |
| T6 | Relevés de plateformes importés | Rapprocher les montants des réservations | Exécution du contrat | Voyageurs (indirectement) | Référence de réservation, nom de l'annonce, dates, montants, libellés de régularisation | Hébergeur | Jusqu'au prochain import ; libellés échus pseudonymisés 3 ans après le départ ; texte brut effacé à la fin de la tâche (7 jours au plus) |
| T7 | Agents d'aide à la décision (modèles de langage) | Instruire les dossiers, répondre aux questions de l'utilisateur | Exécution du contrat ; consentement de l'utilisateur au choix du fournisseur (il saisit sa propre clé) | Utilisateurs ; voyageurs (aucune identité envoyée) | Prompts minimisés et masqués, réponses, conversations | Le fournisseur choisi par l'utilisateur (Anthropic, OpenAI, Mistral, Agnes AI, 1min.AI) | Conversations et traces : durée du compte (**durée à valider**) |
| T8 | Journal d'audit | Tracer qui a décidé quoi (blueprint §12.4, §13.1) | Intérêt légitime (sécurité, preuve) ; obligation légale à vérifier | Utilisateurs | Auteur (`user:<id>`), résumé (cite le nom de l'utilisateur), détail | Hébergeur | Ajout seul. À la suppression du compte : conservé **sans nom ni adresse** ; durée finale à valider |
| T9 | Propriétaires de biens | Rattacher les logements à leur propriétaire (rapports) | Exécution du contrat | Propriétaires de biens | Nom, e-mail, notes | Hébergeur | Durée du compte |
| T10 | Conservation et purge | Appliquer les durées décidées | Obligation légale (limitation de conservation) | Voyageurs, utilisateurs | Comptes par catégorie (aucune donnée personnelle dans le rapport) | Exploitant | Rapports : conservés (nombres seulement) |
| T11 | Journaux techniques | Diagnostiquer, sécuriser | Intérêt légitime | Utilisateurs | Journaux du serveur masqués (e-mails, téléphones, secrets) ; adresse IP traitée en mémoire pour limiter les tentatives (stockée hachée) | Hébergeur | Selon l'hébergeur : **à confirmer** |

## Mesures de sécurité (art. 32)

Isolation par propriétaire (filtre applicatif + RLS PostgreSQL), chiffrement des clés API (AES-256-GCM), mots de passe en scrypt, jetons hachés, journal d'audit en ajout seul, masquage des données personnelles dans les journaux et les envois aux modèles, droits par rôle (`src/lib/rbac.ts`), coupe-circuits, démo en lecture seule. Chiffrement au repos de la base et des sauvegardes : **à confirmer** auprès de l'hébergeur.

## À valider juridiquement

1. Rôle de l'éditeur (responsable ou sous-traitant) pour chaque traitement, et DPA à proposer aux clients.
2. Bases légales T7 (consentement ou exécution du contrat) et T8 (intérêt légitime ou obligation).
3. Durée de conservation des conversations avec les agents, des traces d'agents et du journal d'audit pseudonymisé.
4. Nécessité d'une AIPD (analyse d'impact) : probablement non (pas d'identité de voyageur, pas de profilage de personnes), à confirmer.
5. Désignation d'un DPO : probablement non obligatoire, à confirmer.
