# Droits des personnes

> **Statut : description de ce que le produit fait aujourd'hui, à faire valider juridiquement** (formulation des réponses, délais, vérification d'identité).

Délai de réponse légal : **un mois** (art. 12 RGPD), prorogeable de deux mois pour une demande complexe, avec information de la personne.

## Utilisateur du compte (libre-service)

| Droit | Comment | Détail |
|---|---|---|
| Accès et portabilité (art. 15, 20) | Paramètres › Compte & sécurité › « Données personnelles » › **Exporter mes données** | Archive ZIP : `donnees.json`, un CSV par rubrique, `manifeste.json`. Mot de passe redemandé à chaque export ; consigné au journal d'audit (`account.data_exported`). Plafonds : 50 000 lignes et 10 Mo par rubrique (rubrique tronquée et signalée dans l'archive), 50 Mo pour l'archive (au-delà, l'export est refusé avec un message clair et la remise se fait par un autre moyen) ; JSON non indenté. Le LISEZ-MOI de l'archive liste ce qu'elle ne contient pas (données de calcul, journaux techniques, détail des lignes de relevés) et pourquoi. **Réservé au propriétaire du compte** (permission `account.data`, refus consigné) : l'export porte sur tout l'espace. Un autre utilisateur de l'espace (administrateur, analyste…) s'adresse au propriétaire du compte ou à l'adresse de contact. |
| Rectification (art. 16) | Nom de l'espace modifiable dans Compte & sécurité ; propriétaires dans « Propriétaires » | Le nom et l'adresse e-mail du compte ne sont pas modifiables seuls aujourd'hui : **à écrire à l'adresse de contact** (à compléter) ; amélioration possible. |
| Effacement (art. 17) | Paramètres › Compte & sécurité › « Données personnelles » › **Supprimer mon compte** | Mot de passe + saisie du mot SUPPRIMER. Déconnexion immédiate, e-mail de confirmation avec lien d'annulation, **délai de grâce de 30 jours** (se reconnecter ou ouvrir le lien annule ; la connexion demande de confirmer que se connecter annule la suppression), puis purge définitive par la tâche de conservation, **quel que soit `RETENTION_MODE`**. Entre l'échéance et la purge, la connexion est refusée (« Compte en cours de suppression définitive »). Les liens de réinitialisation de mot de passe en cours sont supprimés à la demande. **Réservé au propriétaire du compte** (permission `account.data`, refus consigné). |
| Limitation, opposition (art. 18, 21) | Sur demande écrite | Pendant le délai de grâce d'une suppression, les lectures et revues automatiques de l'espace sont suspendues. |
| Retrait du consentement (modèles de langage) | Retirer la clé du fournisseur (Paramètres › IA & modèles › Clés fournisseurs) | Plus aucune donnée ne part vers ce fournisseur. |

### Ce que la suppression efface et conserve

- **Efface** : l'espace et tout ce qu'il contient (logements, annonces, réservations, snapshots, décisions, rapports, conversations, clés, propriétaires, tâches), tous les comptes des membres de l'espace (la suppression est réservée au propriétaire et vaut pour l'espace entier), leurs sessions et appareils, leurs inscriptions et invitations en attente. Un membre qui souhaite partir sans supprimer l'espace est retiré par un administrateur (son compte est alors effacé).
- **Conserve** : le journal d'audit de l'espace, **sans le nom ni l'adresse** de la personne (remplacés par « [compte supprimé] » dans les résumés et détails) ; l'auteur reste un identifiant opaque (`user:<id>`) qui ne renvoie plus à personne ; une trace de preuve (`account_deletions`, `account.purged`).
- **Pourquoi conserver le journal** : il est en ajout seul par construction (déclencheurs) : la traçabilité des décisions et l'intégrité de la chaîne d'événements sont sa raison d'être (preuve en cas de litige, sécurité). Le supprimer entièrement est techniquement refusé par la base ; le pseudonymiser est la solution la moins intrusive. **Durée finale à valider.**
- **Sauvegardes** : l'effacement atteint les sauvegardes à leur rotation (durée à confirmer avec l'hébergeur).

### Garde-fous

- Compte de démonstration et démo publique en lecture seule : export et suppression refusés.
- Isolation par propriétaire : l'export et la purge ne lisent que l'espace de la session.
- Un refus de droit est consigné (`access.denied`) ; ces actions sont ouvertes à tout rôle (chacun gère son propre compte), déclarées dans `src/lib/rights-catalog.ts` et `src/lib/audit/coverage.ts`.

## Propriétaire d'un bien

Données saisies par l'utilisateur du compte : export (rubrique « Propriétaires ») et suppression (avec l'espace) par l'utilisateur. Une demande directe d'un propriétaire de bien auprès de l'éditeur est traitée par l'éditeur à la demande de l'utilisateur (l'éditeur agit alors comme sous-traitant, voir le [registre](registre-des-traitements.md)).

## Voyageur

NuitSignal ne collecte volontairement aucune identité de voyageur ([inventaire](inventaire-donnees.md) ; une identité transmise malgré tout par une source est neutralisée à l'enregistrement et, à défaut, pseudonymisée 3 ans après le départ) : une demande d'accès ou d'effacement d'un voyageur doit aboutir à « aucune donnée vous identifiant n'est collectée volontairement par NuitSignal », la source (plateforme de réservation, outil de gestion locative) étant seule à détenir son identité. Procédure à suivre à la réception d'une demande : vérifier cette affirmation sur l'espace concerné (recherche de la référence de réservation), répondre dans le mois, consigner la demande. **Réponse type à faire valider.**

## Visiteur

Page publique « Politique de confidentialité » : `/confidentialite`. Aucune donnée n'est collectée sans inscription ; une inscription non confirmée est effacée au bout de 7 jours (inscriptions échues).

## À valider juridiquement

1. Vérification de l'identité du demandeur d'une demande reçue par e-mail.
2. Réponse type à un voyageur.
3. Rectification du nom et de l'adresse e-mail du compte en libre-service (amélioration à décider).
