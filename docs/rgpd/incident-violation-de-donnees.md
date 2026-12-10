# Procédure d'incident : violation de données personnelles

> **Statut : procédure à valider juridiquement et à jouer à blanc (exercice) avant commercialisation.** Les gestes opérationnels (commandes, requêtes, écrans) sont dans les [runbooks](../runbooks/README.md) ; le runbook [violation-donnees-personnelles.md](../runbooks/violation-donnees-personnelles.md) reprend chacune des six étapes ci-dessous. Cette procédure reste à jouer à blanc.

## Principe

Une **violation de données personnelles** est une destruction, perte, altération, divulgation ou un accès non autorisé à des données personnelles (art. 4.12 RGPD). L'éditeur (responsable de traitement pour le compte et les données de connexion) :

1. **documente** toute violation, même sans notification (registre des violations) ;
2. **notifie la CNIL dans les 72 heures** après en avoir pris connaissance, sauf si la violation n'engendre probablement aucun risque pour les personnes (art. 33). Au-delà de 72 h, la notification est accompagnée des motifs du retard ;
3. **informe les personnes concernées sans délai** si le risque est élevé (art. 34) ;
4. en tant que **sous-traitant** des données de réservation de ses clients, **prévient le client responsable de traitement sans délai** (délai contractuel à fixer dans le DPA : proposition 24 h) pour qu'il tienne ses propres délais.

## Déroulé

| Étape | Délai visé | Qui | Actions | Runbook |
|---|---|---|---|---|
| 1. Détection et qualification | Immédiat | Exploitant | Confirmer l'incident, noter l'heure de prise de connaissance (l'horloge des 72 h part là), geler les preuves (journaux, `audit_events`, `retention_runs`, `webhook_deliveries`). | [violation-donnees-personnelles.md](../runbooks/violation-donnees-personnelles.md) |
| 2. Confinement | < 4 h | Exploitant | Coupe-circuits d'intégration, rotation de `APP_SECRET` si des clés ont pu fuiter (les clés API enregistrées deviennent illisibles : chaque propriétaire les ressaisit), invalidation des sessions (`sessions`, `remember_tokens`), révocation des clés SuperHote et PriceLabs concernées par l'utilisateur. | [fuite-de-secret.md](../runbooks/fuite-de-secret.md) et [violation-donnees-personnelles.md](../runbooks/violation-donnees-personnelles.md) |
| 3. Évaluation du risque | < 24 h | Exploitant + juriste | Quelles données (inventaire), combien de personnes, sensibilité, chiffrement, réversibilité. Décision de notifier. | [violation-donnees-personnelles.md](../runbooks/violation-donnees-personnelles.md) |
| 4. Notification CNIL | **< 72 h** | Responsable de traitement | Téléservice de notification de la CNIL ; contenu minimal : nature, catégories et nombre de personnes et d'enregistrements, contact, conséquences probables, mesures prises. Complément possible en plusieurs fois. | [violation-donnees-personnelles.md](../runbooks/violation-donnees-personnelles.md) |
| 5. Information des personnes et des clients | Sans délai si risque élevé | Responsable de traitement | E-mail (Resend) aux utilisateurs concernés : nature, conséquences, mesures conseillées (changer le mot de passe, révoquer les clés). | [violation-donnees-personnelles.md](../runbooks/violation-donnees-personnelles.md) |
| 6. Correction et retour d'expérience | < 30 jours | Équipe | Cause racine, correctif, test de non-régression, mise à jour de l'inventaire et du registre. | [modele-post-mortem.md](../runbooks/modele-post-mortem.md) |

## Ce que le produit apporte déjà

- **Ce qui limite l'impact** : aucune identité de voyageur collectée volontairement ; clés API chiffrées ; mots de passe en scrypt ; jetons hachés ; journaux masqués.
- **Ce qui aide à enquêter** : journal d'audit en ajout seul (connexions, refus de droits, exports de données, suppressions), historique des livraisons, `retention_runs`.
- **Alertes** : les alertes d'exécution PriceLabs sont notifiées par e-mail ; il n'existe pas encore d'alerte de sécurité dédiée (échecs de connexion en rafale, export massif) : **à définir**.

## Registre des violations

À tenir hors de l'application (document de l'éditeur) : date et heure de prise de connaissance, description, données et personnes concernées, conséquences, mesures, décision de notifier et sa justification, date de notification. Modèle : [modele-post-mortem.md](../runbooks/modele-post-mortem.md) (section « registre des violations de données »).

## À valider juridiquement

1. Qui est le responsable de traitement et qui signe la notification (voir le [registre](registre-des-traitements.md)).
2. Délai de prévenance contractuel envers les clients (proposition : 24 h).
3. Critères de « risque élevé » pour informer les personnes.
4. Coordonnées de contact et éventuel DPO, à publier dans la [politique de confidentialité](politique-de-confidentialite.md).
