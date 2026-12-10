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
- [ ] Anthropic, OpenAI, Mistral, 1min.AI : région de traitement, DPA, non-entraînement ; Agnes AI : clauses contractuelles types, offre payante.
- [ ] SuperHote, PriceLabs : contrats propres à l'utilisateur ; transferts éventuels hors UE.

## Droits et incident ([droits](droits-des-personnes.md), [incident](incident-violation-de-donnees.md))

- [ ] Vérification d'identité d'une demande reçue par e-mail ; réponse type à un voyageur.
- [ ] Rectification du nom et de l'adresse e-mail en libre-service (amélioration produit).
- [ ] Délai de prévenance contractuel des clients en cas de violation ; critères de risque élevé.
- [ ] Rédiger et jouer à blanc les runbooks `docs/runbooks/incident-*.md` (non écrits).
- [ ] Alerte de sécurité dédiée (échecs de connexion en rafale, export massif) : à définir.

## Textes affichés

- [ ] Reformuler l'avertissement Agnes AI (`LlmKeyPanel`) : les noms ne sont pas masqués, seulement e-mails, téléphones, IBAN, cartes et secrets.
- [ ] Avertir à la saisie d'un texte libre (chat, notes d'un propriétaire) de ne pas y écrire de données de personnes.
- [ ] Relire la politique de confidentialité publique (`/confidentialite`) puis retirer son bandeau « version de travail ».
