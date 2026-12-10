# Points à faire valider juridiquement ou contractuellement (US-123)

Synthèse des « À valider » des autres documents de `docs/rgpd/`. Rien ci-dessous n'est tranché par le code : ce sont des décisions juridiques ou des confirmations de tiers, à clore **avant commercialisation**.

## Décisions de l'éditeur à formaliser

- [ ] Identité du responsable de traitement, adresse et contact, DPO éventuel (à publier dans la [politique de confidentialité](politique-de-confidentialite.md)).
- [ ] Rôle (responsable ou sous-traitant) par traitement ; modèle de DPA à proposer aux clients ([registre](registre-des-traitements.md)).
- [ ] Bases légales : T7 (modèles de langage), T8 (journal d'audit).
- [ ] Nécessité d'une AIPD (probablement non).

## Durées ([conservation](politique-de-conservation.md))

- [ ] Journal d'audit pseudonymisé : durée finale (aucun effacement automatique n'existe : table en ajout seul).
- [ ] Conversations avec les agents et traces d'agents (proposition : 12 mois).
- [ ] Sauvegardes : durée et effet d'une suppression.
- [ ] Références de réservation de la plateforme conservées au-delà de 3 ans : à pseudonymiser ou non.
- [ ] Délai de 7 jours : inscriptions consommées, texte brut de relevé.

## Tiers ([sous-traitants et régions](sous-traitants-et-regions.md))

- [ ] Hébergeur : pays, centre de données, DPA, chiffrement au repos, sauvegardes.
- [ ] Resend : région, DPA, suivi des clics désactivé.
- [ ] Anthropic, OpenAI, Mistral, 1min.AI : région de traitement, DPA, non-entraînement ; Agnes AI : région de traitement (à confirmer ; source à joindre : sa politique de confidentialité relue le 03/12/2026), clauses contractuelles types, offre payante.
- [ ] SuperHote, PriceLabs : contrats propres à l'utilisateur ; transferts éventuels hors UE.

## Droits et incident ([droits](droits-des-personnes.md), [incident](incident-violation-de-donnees.md))

- [ ] Vérification d'identité d'une demande reçue par e-mail ; réponse type à un voyageur.
- [ ] Rectification du nom et de l'adresse e-mail en libre-service (amélioration produit).
- [ ] Export et suppression du compte réservés au propriétaire du compte (permission `account.data`) : un autre utilisateur d'un espace passe par lui ou par l'adresse de contact ; valider ce choix (droit d'accès d'un utilisateur non propriétaire à ses propres données).
- [ ] Journal d'audit : la fonction de pseudonymisation est une défense en profondeur (le propriétaire de la base peut toujours désactiver un déclencheur) ; décider si une séparation des rôles en base (propriétaire des migrations distinct du rôle de l'application) est exigée.
- [ ] Délai de prévenance contractuel des clients en cas de violation ; critères de risque élevé.
- [ ] Jouer à blanc les runbooks d'incident ([violation-donnees-personnelles.md](../runbooks/violation-donnees-personnelles.md), [fuite-de-secret.md](../runbooks/fuite-de-secret.md)), rédigés dans [docs/runbooks/](../runbooks/README.md).
- [ ] Alerte de sécurité dédiée (échecs de connexion en rafale, export massif) : à définir.

## Textes affichés

- [ ] Reformuler l'avertissement Agnes AI (`LlmKeyPanel`) : les noms ne sont pas masqués, seulement e-mails, téléphones, IBAN, cartes et secrets.
- [ ] Avertir à la saisie d'un texte libre (chat, notes d'un propriétaire) de ne pas y écrire de données de personnes.
- [ ] Relire la politique de confidentialité publique (`/confidentialite`) puis retirer son bandeau « version de travail ».
