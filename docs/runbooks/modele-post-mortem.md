# Modèle de post-mortem et registre des violations

Deux modèles à copier-coller : le **journal d'incident** (à remplir pendant l'incident, puis transformé en post-mortem) et le **registre des violations de données** (à tenir pour toute violation de données personnelles, notifiée ou non).

Où ranger les copies remplies : aucun emplacement n'est imposé par le code. Convention proposée : un fichier par incident, hors dépôt public (il peut contenir des noms de propriétaires), par exemple dans un dossier privé de l'exploitante. Voir « Manques constatés ».

## Journal d'incident (à remplir pendant)

```text
Incident : <titre court>
Gravité : G1 / G2 / G3 (voir README)
Runbook suivi : <fichier>.md
T0 (heure de la détection ou de la première alerte, Europe/Paris) : <JJ/MM/AAAA hh:mm>
Source de détection : alerte d'exploitation / alerte d'exécution / /api/health / propriétaire / autre

Chronologie (une ligne par action, heure exacte) :
  hh:mm  constat
  hh:mm  action
  hh:mm  résultat
  hh:mm  retour à la normale vérifié
```

Conseil : noter l'heure avant d'agir, pas après. Les commandes passées et leur sortie utile (sans secret) vont dans le journal.

## Post-mortem (à remplir après)

À rédiger dans les 5 jours ouvrés pour toute gravité G1 ou G2, et pour toute G3 qui a duré plus d'une heure. Sans recherche de coupable : une seule exploitante, la question est « qu'est-ce qui aurait évité ou raccourci l'incident ».

### 1. Résumé

Deux ou trois phrases : ce qui s'est passé, qui a été touché, combien de temps.

### 2. Impact

| Mesure | Valeur |
|---|---|
| Début de l'indisponibilité ou de la dégradation | |
| Fin | |
| Durée totale | |
| Budget d'indisponibilité consommé (budget de 3 h 36 par période de 30 jours pour 99,5 %) | |
| RTO constaté (objectif : 8 h) | |
| RPO constaté, si des données ont été perdues (objectif : 24 h) | |
| Propriétaires touchés | |
| Écritures PriceLabs concernées (réussies, en échec, annulées) | |
| Données personnelles concernées ? | oui / non (si oui, ouvrir une ligne du registre ci-dessous) |

### 3. Chronologie

Reprendre le journal, au format `hh:mm  événement`. Distinguer : début réel, détection, premier geste, mitigation, retour à la normale, vérification.

### 4. Cause racine

- Cause immédiate : ce qui a cassé.
- Cause profonde : pourquoi cela a pu casser (configuration, absence de garde-fou, dépendance externe).
- Pourquoi n'a-t-on pas détecté plus tôt ? Une alerte existait-elle (liste dans le README) ? Est-elle arrivée à temps ?

### 5. Ce qui a bien fonctionné / moins bien

Alertes, kill-switch, drapeaux, bouton Rejouer, sauvegardes, documentation : ce qui a aidé, ce qui a manqué.

### 6. Actions correctives

| Action | Type (prévenir, détecter, réparer, documenter) | Échéance | Fait |
|---|---|---|---|
| | | | |

Si un manque de capacité est confirmé (voir la section « Manques constatés » du runbook utilisé), ouvrir une demande et la lier ici. Ne pas considérer le runbook comme à jour tant que l'écart n'est pas consigné.

### 7. Communication

Qui a été prévenu, quand, par quel moyen, avec quel texte (copier le message envoyé). Voir la section « Communication » du runbook utilisé.

## Registre des violations de données personnelles

À tenir pour **toute** violation, y compris celles qui ne sont pas notifiées à la CNIL (RGPD, article 33, paragraphe 5). Une ligne par violation. Le détail de la décision de notifier se trouve dans `docs/rgpd/incident-violation-de-donnees.md` (branche `feat/rgpd-conservation`, PR #161, pas encore fusionnée) et dans [violation-donnees-personnelles.md](violation-donnees-personnelles.md).

| Champ | À renseigner |
|---|---|
| Numéro | `V-AAAA-NN` |
| Date et heure de prise de connaissance (début du délai de 72 h) | |
| Date et heure estimées de la violation | |
| Description des faits | Ce qui s'est passé, comment, par quel vecteur |
| Nature de la violation | confidentialité (accès non autorisé), intégrité (altération), disponibilité (perte ou indisponibilité) |
| Catégories de données concernées | Ex. noms et e-mails de propriétaires, clés API chiffrées, données de réservation |
| Catégories et nombre approximatif de personnes concernées | |
| Nombre approximatif d'enregistrements concernés | |
| Conséquences probables | |
| Mesures prises pour y remédier et limiter les effets | Rotation de secret, blocage de compte, correctif, restauration |
| Risque pour les personnes | aucun / risque / risque élevé, avec la justification |
| Décision de notifier la CNIL | oui / non, avec la justification et l'auteure de la décision |
| Date et heure de la notification à la CNIL | |
| Décision d'informer les personnes concernées | oui / non, avec la justification |
| Date de l'information aux personnes et moyen utilisé | |
| Lien vers le post-mortem | |
| Clôture (date) | |

## Manques constatés

- Aucun emplacement, outil ou modèle n'existe dans l'application pour stocker les post-mortems et le registre : cette page est un modèle à copier. La tenue du registre est une obligation de l'exploitante, pas une fonction de NuitSignal.
- Le journal d'audit de l'application (Historique des décisions › Journal d'audit) ne garde pas l'adresse IP des actions et ne trace pas les connexions échouées : il ne suffit pas à reconstituer un accès non autorisé (voir [fuite-de-secret.md](fuite-de-secret.md)).
- Le budget d'indisponibilité n'est pas calculé par l'application : à estimer à la main à partir des heures d'alerte (table `platform_alerts`) et du journal d'incident.
