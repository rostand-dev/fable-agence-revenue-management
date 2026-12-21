# Restauration depuis une sauvegarde

> **Gravité par défaut : G1.** Objectifs : **RPO 24 h** (au plus un jour de données perdu), **RTO 8 h** (service rétabli en 8 h au plus). Aucune alerte ne déclenche ce runbook : c'est une **décision** de l'exploitante, prise à la fin d'un autre runbook ([base-de-donnees-indisponible.md](base-de-donnees-indisponible.md), [application-indisponible.md](application-indisponible.md), [fuite-de-secret.md](fuite-de-secret.md)).
> **La procédure technique complète, les scripts, leurs options, les contrôles effectués et l'exercice trimestriel sont dans [`docs/sauvegardes.md`](../sauvegardes.md) : ce runbook ne les recopie pas.** Il dit quand restaurer, comment s'y préparer, et ce qu'il faut faire **autour** de la restauration, côté application et intégrations.

## Symptômes et détection : quand restaurer ?

On restaure quand **les données sont perdues ou ne sont plus dignes de confiance**, pas quand le service est simplement arrêté :

| Situation | Restaurer ? |
|---|---|
| Base qui ne démarre plus (`invalid page header`, `could not open file`), volume `nuitsignal-db-19` perdu ou corrompu, VPS perdu | **Oui** (après avoir tenté le démarrage et copié le volume : [base-de-donnees-indisponible.md](base-de-donnees-indisponible.md)) |
| Suppression ou modification de données par erreur ou par un tiers (compromission) | **Oui**, vers une base neuve, pour comparer ou récupérer les lignes concernées ; remplacer la base en service seulement si le dégât est général |
| Base arrêtée ou disque plein, sans corruption | Non : redémarrer, libérer de la place |
| Application en erreur, base saine | Non : [application-indisponible.md](application-indisponible.md) |

Détecter l'état des sauvegardes (sur le VPS) :

```sh
docker exec "$DB" ls -l /backups                  # .dump.enc, .sha256, .manifest, LAST_SUCCESS
docker exec "$DB" cat /backups/LAST_SUCCESS       # date de la dernière réussite : perte de données = écart avec l'incident
```

La tâche planifiée Coolify (`sh /backup/backup.sh`, `0 3 * * *`) et le test mensuel (`sh /backup/verify-latest.sh`, `0 5 1 * *`) signalent leur échec par les notifications de Coolify : onglet **Scheduled Tasks** du service, historique d'exécution de chaque tâche. Une sauvegarde de plus de 26 h (`BACKUP_MAX_AGE_HOURS`) fait échouer `verify-latest.sh`.

## Diagnostic pas à pas

1. **Quelle sauvegarde ?** La plus récente d'avant l'incident. Pour une suppression ou une altération, la dernière **antérieure** au dégât (la rotation garde 7 quotidiennes et 12 mensuelles) ; l'heure d'une sauvegarde est dans son nom (`nuitsignal-AAAAMMJJTHHMMSSZ.dump.enc`, UTC) et le manifeste (`.manifest`) donne son niveau de migrations et ses comptages par table.
2. **A-t-on la clé ?** `BACKUP_ENCRYPTION_KEY` (gestionnaire de mots de passe, **hors du VPS**) et `APP_SECRET`. Sans la première, aucune sauvegarde n'est lisible : il n'y a aucun moyen de la retrouver. Sans la seconde, la base se restaure mais les clés API enregistrées sont illisibles (voir plus bas).
3. **Où est le fichier ?** Volume `nuitsignal-backups` du VPS, ou la copie externe (rclone, `docs/sauvegardes.md`, « Stocker hors du VPS ») si le VPS est perdu : la copie externe doit dater de moins de 24 h.
4. **Chronométrer.** T0 = décision de restaurer ; noter l'heure de chaque étape du tableau « Restaurer, pas à pas » de `docs/sauvegardes.md` pour mesurer le RTO réalisé.

## Mitigation : restaurer

Suivre **`docs/sauvegardes.md`, § « Restaurer, pas à pas (RTO 8 h) »** (9 étapes) sans en sauter une. Les points qui comptent, pour ne pas les rater en urgence :

- **Arrêter `app` avant** (Coolify → Stop sur `app`, `db` reste démarré) : il ne doit ni écrire pendant la restauration, ni créer ses tables dans une base vide.
- **Restaurer dans une base neuve** (`--target-db nuitsignal_restauree`), jamais sur la base en service d'abord ; tout échec des contrôles = ne rien mettre en service.
- **Mettre en service** par `DATABASE_URL` ou par renommage de bases, `app` arrêté (étape 7 du tableau).
- **Avant de redémarrer `app` : fermer les écritures vers l'extérieur.** Sur la base restaurée, NuitSignal ne sait pas ce qui a été écrit chez PriceLabs entre la sauvegarde et l'incident. Dans l'ordre :
  1. `PRICELABS_WRITE_ENABLED` : si elle vaut `true`, la passer à `false` dans Coolify (**Environment Variables**) avant de redémarrer. C'est le verrou d'environnement : aucune écriture chez un vrai compte PriceLabs tant qu'elle n'est pas rouverte.
  2. Au premier démarrage, `app` applique les migrations manquantes (sauvegarde plus ancienne que le code).
  3. Une fois `app` démarré : écran **Intégrations**, **Activer le coupe-circuit** sur PriceLabs (en plus du verrou) tant que la vérification ci-dessous n'est pas faite.

## Retour à la normale et vérification

1. `curl -s https://<domaine>/api/health` : `"status":"ok"`, `"database":"ok"`, puis écran **Santé de la plateforme** : migrations « à jour », les 6 tâches « À l'heure ».
2. **Contrôles métier** : propriétaires, logements, réservations (nuits, montants), journal d'audit (écran **Historique des décisions › Journal d'audit** et `select max(created_at) from audit_events;`) : la dernière ligne doit correspondre à l'heure de la sauvegarde. Le journal d'audit est en ajout seul : **la restauration n'y écrit rien**, la consigner dans le journal d'incident (heure de sauvegarde utilisée, durée, perte).
3. **Clés API illisibles** (si `APP_SECRET` n'est pas celui d'origine) : chaque lecture échoue avec « La clé enregistrée est illisible (APP_SECRET a changé ?). Saisissez-la de nouveau. », et la réception d'un webhook journalise `secret de webhook illisible (APP_SECRET modifié ?)`. Remettre l'`APP_SECRET` d'origine (cas normal : retour à la normale immédiat) ou faire ressaisir chaque clé (propriétaires : PriceLabs et SuperHote par logement, clés de modèles) et, pour chaque compte SuperHote, **Désactiver** puis **Activer les webhooks** dans l'onglet SuperHote du logement.
4. **Réconcilier avec l'extérieur**, avant de rouvrir l'écriture :
   - Lectures : laisser le planificateur relire, ou lancer **Relire SuperHote maintenant** et **Relire PriceLabs maintenant** (onglets du logement). Les réservations manquantes (reçues après la sauvegarde) reviennent par la réconciliation SuperHote ; les livraisons de webhook `FAILED` d'avant la sauvegarde sont dans **Intégrations › Erreurs d'ingestion**.
   - Écritures PriceLabs : lister les actions exécutées depuis la sauvegarde (elles n'existent plus dans la base restaurée) en comparant avec l'historique de PriceLabs et le journal des écritures, puis laisser la **relecture de dérive** (6 h au plus) ouvrir des alertes `DRIFT` pour les écarts ; traiter chacune ([pricelabs-ecriture-en-echec.md](pricelabs-ecriture-en-echec.md)). Une action exécutée chez PriceLabs mais inconnue de la base restaurée n'a ni alerte ni retour arrière possible dans NuitSignal : à vérifier **à la main dans PriceLabs**.
   - Ne lever le coupe-circuit puis ne rouvrir `PRICELABS_WRITE_ENABLED=true` qu'après cette vérification.
5. **Sessions** : les connexions antérieures à la sauvegarde existent encore ; les propriétaires qui ont changé leur mot de passe depuis retrouvent l'ancien. Dire de se reconnecter, et de changer le mot de passe si besoin.
6. Lancer une sauvegarde (`docker exec "$DB" sh /backup/backup.sh`) pour repartir d'un point de reprise sain, puis `sh /backup/verify-latest.sh` dès que possible.
7. Consigner : heure de fin (RTO réalisé : T0 à fin), perte réelle (RPO réalisé : heure de la sauvegarde à l'heure de l'incident). RTO > 8 h ou RPO > 24 h : revoir la procédure (post-mortem).

## Communication

- **Prévenir chaque propriétaire d'espace** avant de rouvrir, avec l'heure de la sauvegarde restaurée : ce qui est postérieur est perdu (décisions, validations, réservations déjà relues sont rejouées par la lecture ; saisies manuelles et confirmations sont à refaire).
  ```sql
  select t.name as espace, u.email from users u join tenants t on t.id = u.tenant_id where u.role = 'OWNER' order by t.name;
  ```
- Dire quelles clés API sont à ressaisir (le cas échéant) et que l'écriture PriceLabs reste fermée le temps de la vérification.
- Si la restauration fait suite à une compromission ou à une fuite de données personnelles : [violation-donnees-personnelles.md](violation-donnees-personnelles.md) (délai de 72 h).

## Post-mortem

[modele-post-mortem.md](modele-post-mortem.md), avec : RTO et RPO réalisés ; la cause de la perte ; la copie externe et la clé étaient-elles là, au bon âge ; un exercice complet depuis la copie externe est-il à refaire (`docs/sauvegardes.md`, « Exercice mensuel », point 3).

## Manques constatés

- **Pas de point de reprise à la minute** : le RPO est de 24 h par construction (une sauvegarde logique par nuit, pas d'archivage des journaux WAL).
- **Aucune alerte applicative** sur l'âge de la dernière sauvegarde ni sur l'échec de la tâche planifiée : seul Coolify (notifications de la tâche) prévient, et `verify-latest.sh` une fois par mois.
- **Pas de commande de réconciliation PriceLabs après restauration** : la comparaison entre ce que NuitSignal croit avoir écrit et l'état chez PriceLabs repose sur la relecture de dérive (actions présentes dans la base restaurée seulement) et sur une vérification manuelle.
- **Pas de journalisation de la restauration dans le journal d'audit** (en ajout seul, hors de portée d'un script de restauration) : la trace est le journal d'incident.
